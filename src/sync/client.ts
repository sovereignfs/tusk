import { deleteCard } from '../actions/cards';
import { duplicateOccurrences } from '../actions/series';
import type { LocalDatabase } from '../local/db';
import { type DeskCipher, attachCipher, cipherOf, hasPlainContent } from '../local/seal';
import {
  type Refusal,
  type Settled,
  allChecksOf,
  allDeskRows,
  commitMutation,
  lastSyncedAt,
  outboxSize,
  readCursor,
  readOutbox,
  settle,
  startSnapshot,
} from '../local/store';
import { LIMITS, type Mutation, PROTOCOL_VERSION } from './format';
import type { Transport } from './transport';
import { parseMutation } from './validate';

/**
 * A device's side of sync for one account (DESIGN.md §8): **commit** a mutation to the working copy and the outbox, **sync** the outbox to the server
 * and take what it answers, and tell whoever is listening that something changed. It is made of a database, a transport and a clock, all given, so
 * that a test makes devices out of them and no real network or time is involved.
 *
 * Nothing here is awaited by a screen: a screen calls `commit`, which finishes when the working copy has the change, and reads the working copy. It
 * never waits for `sync`, and nothing in the UI depends on one having happened (AGENTS.md).
 */
/** The first page of a snapshot (DESIGN.md §8.5): small, so that the first list can be drawn while the rest arrives. */
export const FIRST_PAGE = 100;

export class InvalidMutation extends Error {
  constructor(readonly reason: string) {
    super(`not a mutation: ${reason}`);
    this.name = 'InvalidMutation';
  }
}

export type SyncOutcome =
  | { status: 'synced' }
  | { status: 'offline' }
  /** The Desk has a key this device does not, so what it has to send is held (DESIGN.md §9.3) until it is given the key. */
  | { status: 'held' }
  | { status: 'signed-out' }
  | { status: 'update-required' }
  | { status: 'account-deleted' }
  | { status: 'rate-limited'; retryAfterMs: number }
  | { status: 'error' };

export interface SyncClientOptions {
  db: LocalDatabase;
  transport: Transport;
  now?: () => number;
  /** Told when something other than this client changed the working copy: another tab (`BroadcastChannel`), for the loop and for the screens. */
  channel?:
    | Pick<BroadcastChannel, 'postMessage' | 'addEventListener' | 'removeEventListener' | 'close'>
    | undefined;
  /** The most rounds of one `sync()`: a device with a very long way to catch up goes on at the next trigger. */
  maxRounds?: number;
}

export class SyncClient {
  private readonly listeners = new Set<() => void>();
  private readonly writeListeners = new Set<() => void>();
  private readonly refusalListeners = new Set<(refusals: Refusal[]) => void>();
  private readonly now: () => number;
  private readonly onChannel = (event: Event) => {
    this.emit();
    if ((event as MessageEvent).data?.type === 'write') this.emitWrites();
  };

  constructor(private readonly options: SyncClientOptions) {
    this.now = options.now ?? Date.now;
    options.channel?.addEventListener('message', this.onChannel);
  }

  get db(): LocalDatabase {
    return this.options.db;
  }

  /**
   * Applies a mutation to the working copy and queues it, as one write. It is checked first with the rules the server will use, so that a mutation
   * that would be refused is a bug found here and never queued. Resolves when the change is in the working copy, which is when a screen can show it.
   */
  private committing: Promise<unknown> = Promise.resolve();

  /**
   * Writes a mutation to the working copy and the outbox. **One at a time, in the order they were made:** sealing is asynchronous and takes longer for some
   * mutations than others, and a screen does not wait for one commit before the next, so without this a later edit could be written before an earlier one
   * and be undone by it.
   */
  commit(mutation: unknown): Promise<void> {
    const run = this.committing.then(() => this.commitNow(mutation));
    this.committing = run.catch(() => undefined);
    return run;
  }

  private async commitNow(mutation: unknown): Promise<void> {
    const parsed = parseMutation(mutation);
    if (!parsed.ok) throw new InvalidMutation(parsed.reason);
    // A Desk with a key of its own is sealed on its way in (DESIGN.md §9.2): what is written to the working copy and queued is what the server will hold,
    // and a mutation that cannot be sealed throws before anything is written, so nothing is ever kept or sent in the clear.
    const cipher = cipherOf(this.options.db);
    const parts = cipher ? await cipher.seal(this.options.db, parsed.value) : [parsed.value];
    if (cipher)
      for (const part of parts) {
        const sealed = parseMutation(part, { plain: 'refuse' });
        if (!sealed.ok) throw new InvalidMutation(sealed.reason);
      }
    for (const part of parts) await commitMutation(this.options.db, part, this.now());
    this.announce('write');
  }

  private gate: (() => Promise<boolean>) | undefined;

  /**
   * A question asked before each sync, answered true to go on. The key context uses it to learn whether the Desk has a key before a device that was away
   * sends changes made in the clear: it seals what is waiting if it has the key, and holds it if it has not (DESIGN.md §9.3).
   */
  setGate(gate: (() => Promise<boolean>) | undefined): void {
    this.gate = gate;
  }

  /**
   * Seals what is waiting to be sent, where it is in the clear: edits made before the Desk had a key, or on a device that had not heard that it did. The
   * waiting changes keep their place in the order. Returns how many entries were sealed.
   */
  async resealOutbox(): Promise<number> {
    const db = this.options.db;
    const cipher = cipherOf(db);
    if (!cipher) return 0;
    let sealed = 0;
    for (const entry of await readOutbox(db, Number.MAX_SAFE_INTEGER)) {
      if (!hasPlainContent(entry.mutation)) continue;
      let parts: Mutation[];
      try {
        // `adopt`: a list made in the clear here is in the working copy with no key, and is given one now, as the move does (`migrate.ts`); without it
        // the list could never be sealed, and would be held back for good.
        parts = await cipher.seal(db, entry.mutation, { adopt: true });
      } catch {
        // A list this device has not heard the key of yet: it stays as it is, and is not sent.
        continue;
      }
      const [first, ...rest] = parts;
      if (!first) continue;
      await db.put('outbox', { n: entry.n, mutation: first, queuedAt: entry.queuedAt });
      for (const extra of rest)
        await db.add('outbox', { mutation: extra, queuedAt: entry.queuedAt });
      sealed += 1;
    }
    return sealed;
  }

  /** Whether anything waiting to be sent has content in the clear. */
  async hasPlainWaiting(): Promise<boolean> {
    return (await readOutbox(this.options.db, Number.MAX_SAFE_INTEGER)).some((entry) =>
      hasPlainContent(entry.mutation),
    );
  }

  /** Commits a mutation of the move to a key (§9.3): like `commit`, and a list with no key is given one. */
  async commitMigration(mutation: unknown): Promise<void> {
    const parsed = parseMutation(mutation);
    if (!parsed.ok) throw new InvalidMutation(parsed.reason);
    const cipher = cipherOf(this.options.db);
    if (!cipher) throw new InvalidMutation('the move needs the key');
    for (const part of await cipher.seal(this.options.db, parsed.value, { adopt: true })) {
      const sealed = parseMutation(part);
      if (!sealed.ok) throw new InvalidMutation(sealed.reason);
      await commitMutation(this.options.db, part, this.now());
    }
    this.announce('write');
  }

  /**
   * Gives this working copy the key to seal and open with, or takes it away. What is shown is read again: the same rows that were blank ciphertext a
   * moment ago are the Desk.
   */
  setCipher(cipher: DeskCipher | undefined): void {
    attachCipher(this.options.db, cipher);
    this.emit();
  }

  /** Calls `listener` when the working copy changes, in this tab or in another. Returns the way to stop. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Calls `listener` when a mutation was written, in this tab or another: what the sync loop waits for. **Not when a sync ended**, which changes the
   * working copy too but gives the loop nothing to send, and which it would otherwise answer with another sync, for ever.
   */
  onWrite(listener: () => void): () => void {
    this.writeListeners.add(listener);
    return () => this.writeListeners.delete(listener);
  }

  /** Calls `listener` with the changes the server refused, which have been undone locally and which the person is to be told of. */
  onRefused(listener: (refusals: Refusal[]) => void): () => void {
    this.refusalListeners.add(listener);
    return () => this.refusalListeners.delete(listener);
  }

  /** Reads the working copy: a query from `src/local/store.ts`, run against this client's database. */
  read<T>(query: (db: LocalDatabase) => Promise<T>): Promise<T> {
    return query(this.options.db);
  }

  /**
   * Whether this device has ever heard from the server. Until it has, a new device has nothing to show, and the app can say it is loading; after it,
   * never: a device that has synced once paints from its own copy at once, on any network (DESIGN.md §8.5).
   */
  async hasSynced(): Promise<boolean> {
    return (await lastSyncedAt(this.options.db)) !== undefined;
  }

  /** The number of changes waiting to be sent. */
  pending(): Promise<number> {
    return outboxSize(this.options.db);
  }

  /**
   * Sends the outbox and takes the answer, and again while there is more to send or to take, up to `maxRounds`. **Never throws for the network**:
   * what went wrong is the outcome, and the outbox is left as it was, so that the next try sends the same.
   */
  async sync(options: { pullOnly?: boolean } = {}): Promise<SyncOutcome> {
    // Whether this device may send what it has is asked first (see `setGate`): a Desk that got a key while it was away must not be sent to in the clear.
    // `pullOnly` sends nothing, so it asks nothing: it is how a device with a key finds out what it needs before it seals what it holds.
    if (!options.pullOnly && this.gate && !(await this.gate())) return { status: 'held' };
    const rounds = this.options.maxRounds ?? 200;
    for (let round = 0; round < rounds; round++) {
      const sent = options.pullOnly
        ? []
        : await readOutbox(this.options.db, LIMITS.mutationsPerRequest);
      const cursor = await readCursor(this.options.db);
      const result = await this.options.transport({
        protocol: PROTOCOL_VERSION,
        cursor,
        mutations: sent.map((entry) => entry.mutation),
        // A device with nothing asks for a small first page, so that something is on the screen at once; the pages after it are the usual size.
        ...(cursor === 0 ? { limit: FIRST_PAGE } : {}),
      });

      if (result.kind === 'offline') return { status: 'offline' };
      if (result.kind === 'signed-out') return { status: 'signed-out' };
      if (result.kind === 'update-required') return { status: 'update-required' };
      if (result.kind === 'account-deleted') return { status: 'account-deleted' };
      if (result.kind === 'snapshot-required') {
        // Too far behind for a pull: start again from nothing, keeping what is shown and the outbox, and ask again at once.
        await startSnapshot(this.options.db, crypto.randomUUID());
        continue;
      }
      if (result.kind === 'rate-limited')
        return { status: 'rate-limited', retryAfterMs: result.retryAfterMs };
      if (result.kind === 'error') return { status: 'error' };

      const { response } = result;
      const settled: Settled = await settle(
        this.options.db,
        sent,
        response.results,
        response.pull,
        this.now(),
      );
      this.announce('synced');
      // What was pulled can hold two open occurrences of one series (§8.4); this device deletes the later, as every device does.
      if (response.pull.rows.length > 0) {
        await this.resolveOccurrences();
        await this.heal();
      }
      if (settled.refused.length > 0)
        for (const listener of this.refusalListeners) listener(settled.refused);

      // Another round if the server has more for us, or we sent a full request and may have more to send; stop when neither moves.
      const fullRequest = sent.length >= LIMITS.mutationsPerRequest;
      if (!settled.more && !fullRequest) return { status: 'synced' };
      if (settled.answered === 0 && !settled.more) return { status: 'synced' };
    }
    return { status: 'synced' };
  }

  /**
   * A row that opened only under another list's key (see `DeskCipher.stale`) is sealed again under its own, so that it reads on its own key for as long as
   * it lives. Every device that sees it does the same, to the same values, and when they have all done it none sees a stale row and it stops.
   */
  private async heal(): Promise<void> {
    const db = this.options.db;
    const cipher = cipherOf(db);
    if (!cipher || cipher.stale.size === 0) return;
    for (const key of [...cipher.stale]) {
      const change = await cipher.heal(db, key);
      if (!change) continue;
      try {
        await this.commit({ mutationId: crypto.randomUUID(), changes: [change] });
      } catch {
        // A row whose list has no key cannot be sealed again, and is left as it is.
      }
    }
  }

  /**
   * **Two open occurrences of one series** arrive when two devices complete the same one on different days (DESIGN.md §8.4, §12.1). Whichever sees both
   * deletes the later by the rule in `duplicateOccurrences`, which every device applies alike, so they end with the same one. A card deleted that way can be
   * brought back like any other.
   */
  private async resolveOccurrences(): Promise<void> {
    const db = this.options.db;
    const cards = (await allDeskRows(db)).cards;
    const ids = { newId: () => crypto.randomUUID() };
    for (const id of duplicateOccurrences(cards)) {
      const card = cards.find((each) => each.id === id);
      const result = deleteCard(card, ids, await allChecksOf(db, id));
      if (result.ok) await this.commit(result.mutation);
    }
  }

  /** Stops listening to other tabs. The working copy is left as it is. */
  close(): void {
    this.options.channel?.removeEventListener('message', this.onChannel);
    this.listeners.clear();
    this.writeListeners.clear();
    this.refusalListeners.clear();
  }

  private announce(type: 'write' | 'synced'): void {
    this.emit();
    if (type === 'write') this.emitWrites();
    this.options.channel?.postMessage({ type });
  }

  private emitWrites(): void {
    for (const listener of this.writeListeners) listener();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

export type { Mutation };
