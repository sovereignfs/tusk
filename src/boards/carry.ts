import { openContent, sealContent } from '../cipher/content';
import { latestEpoch } from '../cipher/keyring';
import type { RingOf } from '../cipher/open-tree';
import { readSealed } from '../cipher/sealed-form';
import type { Carried, MoveTargets, ResealRow } from '../workspaces/format';

/**
 * **A card carried to where its content is not sealed for, sealed anew in the browser** (task 20.4): moved to or from a sealed board, or copied on one, its
 * title and description, checklist items and comments keep the form they had until this does it. Each value is opened with the key of where it was sealed
 * (or taken as it is, if it was plain), and sealed for the board, row and column it is now at that board's latest epoch (or sent plain, to a board that is
 * not sealed), a page at a time (`card.reseal`). Whatever this browser holds no key for is left for someone who does: the board's read names the cards that
 * are carried, and any editor's browser that opens it carries on.
 */
export interface CarryDeps {
  readonly fetch: typeof fetch;
  readonly ringOf: RingOf;
  /** Sends an operation as it is (already sealed). Says whether it was applied. */
  send(op: Record<string, unknown>): Promise<boolean>;
}

/** What a page of `card.reseal` may weigh, under the door's 64 KiB for a request. */
const PAGE_BYTES = 48 * 1024;
/** Pages of one card in a call: a card with the most of everything is about 40. */
const MOST_PAGES = 60;

/**
 * Seals what is left of a card for where it is. `done` once nothing is left (false if this browser could not finish it, which is tried again later), and
 * how many values it sealed.
 */
export async function resealCard(
  cardId: string,
  deps: CarryDeps,
): Promise<{ done: boolean; sealed: number }> {
  let sealed = 0;
  for (let page = 0; page < MOST_PAGES; page++) {
    const carried = await read(deps.fetch, cardId);
    if (!carried) return { done: false, sealed };
    if (carried.rows.length === 0) return { done: true, sealed };
    const rows = await sealedAnew(carried, deps.ringOf);
    if (rows.length === 0) return { done: false, sealed };
    for (const batch of batches(rows)) {
      if (!(await deps.send({ op: 'card.reseal', id: cardId, rows: batch })))
        return { done: false, sealed };
      sealed += batch.length;
    }
  }
  return { done: false, sealed };
}

/** The rows of a page sealed for where they are now: those this browser can open and seal. */
export async function sealedAnew(carried: Carried, ringOf: RingOf): Promise<ResealRow[]> {
  const here = carried.epoch === null ? undefined : ringOf('board', carried.boardId);
  // A sealed board whose latest key this browser does not hold yet: nothing it seals would be taken.
  if (carried.epoch !== null && (!here || latestEpoch(here) !== carried.epoch)) return [];
  const out: ResealRow[] = [];
  for (const row of carried.rows) {
    const text = await opened(row.value, ringOf);
    if (text === undefined) continue;
    const value =
      here && carried.epoch !== null
        ? await sealContent(
            here,
            carried.epoch,
            {
              scope: 'board',
              scopeId: carried.boardId,
              table: row.table,
              row: row.id,
              column: row.column,
            },
            text,
          )
        : text;
    out.push({ ...row, value });
  }
  return out;
}

/** A value as it was written: opened with the key of where it was sealed, or as it is if it was not. Undefined where this browser holds no such key. */
async function opened(value: string, ringOf: RingOf): Promise<string | undefined> {
  const sealed = readSealed(value);
  if (!sealed) return value;
  const ring = ringOf(sealed.target.scope, sealed.target.scopeId);
  if (!ring) return undefined;
  try {
    return await openContent(ring, value);
  } catch {
    return undefined;
  }
}

function batches(rows: readonly ResealRow[]): ResealRow[][] {
  const out: ResealRow[][] = [];
  let batch: ResealRow[] = [];
  let bytes = 0;
  for (const row of rows) {
    const size = JSON.stringify(row).length * 3;
    if (batch.length > 0 && (bytes + size > PAGE_BYTES || batch.length >= 40)) {
      out.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(row);
    bytes += size;
  }
  if (batch.length > 0) out.push(batch);
  return out;
}

async function read(fetcher: typeof fetch, cardId: string): Promise<Carried | undefined> {
  try {
    const reply = await fetcher(`/api/cards/${cardId}/carried`, { cache: 'no-store' });
    return reply.ok ? ((await reply.json()) as Carried) : undefined;
  } catch {
    return undefined;
  }
}

type Target = MoveTargets['boards'][number];

/**
 * **The labels a card has on the board it moves to, to or from a sealed one** (task 20.4): each of its labels is the one there with the same name and colour,
 * made there first (sealed for it, if it is sealed) when there is none, as the server does between two boards it can read. Undefined if one could not be
 * made, or the board is sealed and this browser holds no key of it.
 */
export async function labelsThere(
  labels: readonly { readonly name: string; readonly color: string }[],
  there: Target,
  deps: CarryDeps,
): Promise<string[] | undefined> {
  const ring = there.sealed ? deps.ringOf('board', there.id) : undefined;
  if (there.sealed && !ring) return undefined;
  const out: string[] = [];
  for (const label of labels) {
    const found = there.labels.find(
      (each) => each.name === label.name && each.color === label.color,
    );
    if (found) {
      if (!out.includes(found.id)) out.push(found.id);
      continue;
    }
    const id = crypto.randomUUID();
    const name = ring
      ? await sealContent(
          ring,
          latestEpoch(ring),
          { scope: 'board', scopeId: there.id, table: 'label', row: id, column: 'name' },
          label.name,
        )
      : label.name;
    // A label without a name is a colour alone, and is not content.
    const sent = await deps.send({
      op: 'label.create',
      id,
      boardId: there.id,
      name: label.name === '' ? '' : name,
      color: label.color,
    });
    if (!sent) return undefined;
    out.push(id);
  }
  return out;
}

/** An operation sent as it is, for what a board's own queue does not send: what goes to another board, and what seals a carried card anew. */
export async function sendOp(op: Record<string, unknown>): Promise<boolean> {
  try {
    const reply = await fetch('/api/ops', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ opId: crypto.randomUUID(), ...op }),
    });
    if (!reply.ok) return false;
    return ((await reply.json()) as { status?: string }).status === 'applied';
  } catch {
    return false;
  }
}
