import { openSecret, wrapForPublication } from '../cipher/publication';
import type { AppKeys, MyKeys, OpenedIdentity, PersonKeys } from '@sovereignfs/sdk/keys';
import {
  handOnDocument,
  packGrant,
  unpackGrant,
  unwrapHanded,
  wrapHanded,
} from '../cipher/hand-on';
import { type KeyScope, type Keyring, latestEpoch, nextEpoch } from '../cipher/keyring';

/**
 * **Keys handed on, in the background** (RFC 0001 §3.4 and amendment 2, task 20.4 slices (c) and (d)), in both modes: people's keys come from core in suite
 * mode and from Tusk's vault standalone. Every member's open Tusk does it, so that someone added is let in as soon as anyone who holds the key opens Tusk
 * (decided with the owner, 2026-12-17). One pass:
 *
 * 1. **A new epoch where someone stopped reading** (slice (d)): a container whose key is with someone who can no longer read it is moved on to a fresh
 *    epoch from the keyring this person holds (`key.rotate`), which takes the key from them; the others who read it are then waiting for it.
 * 2. **What was handed to this person is kept.** Each grant waiting for them is opened with the SDK's `openShared`, which checks the sharer's signature
 *    against the sharer's keys, and the keyring is kept as their own record (`keep`, `key.keep`), which uses the grant up.
 * 3. **Who is waiting is handed the key.** For each person who can read a container this person holds the key of and has none, their keys are asked
 *    for, checked (`checkPerson`), and a fresh hand-over key is shared to them with the keyring under it (`key.grant`).
 *
 * Someone who has not opened Tusk yet has no keys at core: they are left waiting, and the next pass tries again. **A person whose keys changed** is not
 * handed anything, nor anything of theirs opened, until this person says to go on with them: the pass says who (`changed`), the page asks
 * (`ChangedKeys.tsx`), and `trustChanged` remembers the new keys for the next pass. Nothing else in a pass is ever shown: what fails is tried again at
 * the next.
 */
export interface HandOnDeps {
  readonly accountId: string;
  /** The SDK's keys in the page, for this app at this core. */
  readonly keys: AppKeys;
  /** This person's app key, open. */
  readonly appKey: CryptoKey;
  readonly fetch: typeof fetch;
  /** The keyrings this person holds. */
  ringOf(scope: KeyScope, scopeId: string): Keyring | undefined;
  /** Keeps a keyring as this person's own record, and holds it from now on. Says whether the server took it. */
  keep(scope: KeyScope, scopeId: string, ring: Keyring): Promise<boolean>;
  /**
   * Moves a container on to the keyring's new epoch, keeping it as this person's record (`key.rotate`), and holds it. Says whether it was applied. A
   * published board's carries its new keyring wrapped under the link's secret (`publication`, task 20.5).
   */
  rotate(scope: KeyScope, scopeId: string, ring: Keyring, publication?: string): Promise<boolean>;
  /** Sends one operation through `POST /api/ops`. Says whether it was applied. */
  send(op: Record<string, unknown>): Promise<boolean>;
}

/** Someone whose account's signing key is not the one this browser remembers for them: their keys, to trust if the person says so. */
export interface ChangedPerson {
  readonly accountId: string;
  readonly name: string;
  readonly keys: PersonKeys;
}

export interface HandOnResult {
  readonly kept: number;
  readonly handed: number;
  /** New epochs made, for containers whose key was with someone who stopped reading them (slice (d)). */
  readonly rotated: number;
  /** People this pass handed nothing to, nor took anything from, because their keys changed. */
  readonly changed: readonly ChangedPerson[];
}

interface Content {
  grants: {
    scope: KeyScope;
    scopeId: string;
    fromAccountId: string;
    epoch: number;
    record: string;
  }[];
  waiting: { scope: KeyScope; scopeId: string; accountId: string }[];
  rekey: { scope: KeyScope; scopeId: string; epoch: number; publication?: string }[];
}

const NOTHING: HandOnResult = { kept: 0, handed: 0, rotated: 0, changed: [] };

async function read<T>(fetcher: typeof fetch, path: string): Promise<T | undefined> {
  try {
    const reply = await fetcher(path, { cache: 'no-store' });
    return reply.ok ? ((await reply.json()) as T) : undefined;
  } catch {
    return undefined;
  }
}

export async function handOn(deps: HandOnDeps): Promise<HandOnResult> {
  let content = await read<Content>(deps.fetch, '/api/keys/content');
  if (!content) return NOTHING;

  // 1. A new epoch for each container whose key is with someone who stopped reading it (slice (d)), made from the keyring this person holds at its
  // current epoch. Another holder may have made it first: that is refused, and this person is handed it like anyone else. The others who read it are
  // then waiting, so what the server says is read again.
  let rotated = 0;
  for (const each of content.rekey) {
    const ring = deps.ringOf(each.scope, each.scopeId);
    if (!ring || latestEpoch(ring) !== each.epoch) continue;
    const next = nextEpoch(ring);
    // A published board's address goes on reading it: the new keyring is wrapped under the same secret, opened from the publication with this one.
    let publication: string | undefined;
    if (each.publication !== undefined) {
      try {
        const secret = await openSecret(ring, each.publication, each.scopeId);
        publication = await wrapForPublication(next, secret, each.scopeId);
      } catch {
        continue;
      }
    }
    if (await deps.rotate(each.scope, each.scopeId, next, publication)) rotated += 1;
  }
  if (rotated > 0) content = (await read<Content>(deps.fetch, '/api/keys/content')) ?? content;
  if (content.grants.length === 0 && content.waiting.length === 0) return { ...NOTHING, rotated };

  const mine = await read<{ keys: MyKeys }>(deps.fetch, '/api/keys/me');
  if (!mine) return NOTHING;
  const opened = await deps.keys.identity(deps.appKey, mine.keys);
  if (!opened.ok) return NOTHING;
  const identity: OpenedIdentity = opened.identity;

  // Each person's keys are asked of core once a pass, and checked once. One whose keys changed is told of, once.
  const people = new Map<string, Awaited<ReturnType<AppKeys['checkPerson']>> | undefined>();
  const changed: ChangedPerson[] = [];
  const person = async (accountId: string) => {
    if (!people.has(accountId)) {
      const found = await read<{ sub: string; name?: string; keys: PersonKeys }>(
        deps.fetch,
        `/api/keys/people/${encodeURIComponent(accountId)}`,
      );
      const checked = found ? await deps.keys.checkPerson(found.keys) : undefined;
      people.set(accountId, checked);
      if (found && checked && !checked.ok && checked.reason === 'changed')
        changed.push({ accountId, name: found.name ?? '', keys: found.keys });
    }
    const checked = people.get(accountId);
    return checked?.ok ? checked.person : undefined;
  };

  let kept = 0;
  for (const grant of content.grants) {
    const from = await person(grant.fromAccountId);
    if (!from) continue;
    const holder = { accountId: deps.accountId, scope: grant.scope, scopeId: grant.scopeId };
    let handOver: Uint8Array | undefined;
    try {
      const { shared, ring } = unpackGrant(grant.record);
      handOver = await deps.keys.openShared({
        record: shared,
        documentId: handOnDocument(grant.scope, grant.scopeId),
        me: { sub: mine.keys.sub },
        from,
        identity,
      });
      const keyring = await unwrapHanded(ring, handOver, holder);
      if (await deps.keep(grant.scope, grant.scopeId, keyring)) kept += 1;
    } catch {
      // A grant that does not open for this person, from this sharer, is not theirs: it stays until it is replaced or its container goes.
    } finally {
      handOver?.fill(0);
    }
  }

  let handed = 0;
  for (const waiting of content.waiting) {
    const ring = deps.ringOf(waiting.scope, waiting.scopeId);
    if (!ring) continue;
    const to = await person(waiting.accountId);
    if (!to) continue;
    const handOver = deps.keys.newDocumentKey();
    try {
      const shared = await deps.keys.share({
        documentKey: handOver,
        documentId: handOnDocument(waiting.scope, waiting.scopeId),
        to,
        identity,
      });
      const wrapped = await wrapHanded(ring, handOver, {
        accountId: waiting.accountId,
        scope: waiting.scope,
        scopeId: waiting.scopeId,
      });
      if (
        await deps.send({
          op: 'key.grant',
          scope: waiting.scope,
          scopeId: waiting.scopeId,
          accountId: waiting.accountId,
          epoch: latestEpoch(ring),
          record: packGrant(shared, wrapped),
        })
      )
        handed += 1;
    } catch {
      // Tried again at the next pass.
    } finally {
      handOver.fill(0);
    }
  }
  return { kept, handed, rotated, changed };
}
