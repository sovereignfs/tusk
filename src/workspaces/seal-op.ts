import { sealContent } from '../cipher/content';
import { latestEpoch } from '../cipher/keyring';
import type { RingOf } from '../cipher/open-tree';
import type { Op } from './format';
import { SEALED_ARGS } from './sealed-args';

/**
 * **An operation's content sealed before it is sent** (RFC 0001 §4, task 20.4): each argument `sealed-args.ts` names, under the latest epoch of its
 * container's key, for the row and column it is written to. A container this browser holds no key of is left as it is: one that is not sealed takes plain
 * text, and one that is refuses it, which the screen says. The empty text is not content (no description), and is sent as it is.
 *
 * `boardId` is the board the operation is on, which an operation on a card or a list does not name: the screen it comes from knows.
 */
export async function sealOp<T extends Op>(
  op: T,
  where: { boardId?: string },
  ringOf: RingOf,
): Promise<T> {
  const args = SEALED_ARGS[op.op];
  if (!args) return op;
  const out: Record<string, unknown> = { ...op };
  for (const each of args) {
    const value = out[each.arg];
    if (typeof value !== 'string' || value === '') continue;
    const row = out[each.row];
    if (typeof row !== 'string') continue;
    // A board's own rows are sealed for it; a row on a board, for the board the operation is on: the one it makes, for a create (its first list).
    const scopeId =
      each.scope === 'workspace' || each.table === 'board'
        ? row
        : op.op === 'board.create'
          ? op.id
          : where.boardId;
    if (!scopeId) continue;
    const ring = ringOf(each.scope, scopeId);
    if (!ring) continue;
    out[each.arg] = await sealContent(
      ring,
      latestEpoch(ring),
      { scope: each.scope, scopeId, table: each.table, row, column: each.column },
      value,
    );
  }
  return out as T;
}
