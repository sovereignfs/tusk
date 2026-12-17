import { type SQL, sql } from 'drizzle-orm';
import { readSealed } from '../cipher/sealed-form';
import type { Database } from '../db/client';
import { dbGet } from '../db/exec';
import type { OpRefusal, OpRequest } from './format';
import { SEALED_ARGS } from './sealed-args';
import { tablesOf } from './tables';

/**
 * **What an operation writes as content, checked without being read** (RFC 0001 §4, task 20.4), in the operation's transaction before anything is written.
 * For each argument `sealed-args.ts` names:
 *
 * - into a container that is sealed (its `key_epoch` set), the value must be sealed content **for this container, table, row and column, under its current
 *   epoch**: plain text is refused (`invalid`), and so is a value written under an epoch that is no longer the latest (`stale`: the browser reads the
 *   keys again and seals anew);
 * - into one that is not, a sealed value is refused (`invalid`), so that nothing is written that nobody can read.
 *
 * The container of a row that exists is the one it is in, never the one the value names; of a new row, the one the operation puts it in. A row or container
 * this cannot find is left to the operation, which refuses what is not the caller's as it always does: this decides only the form, and says nothing of
 * who may write. A new workspace or board is sealed when the create carries its creator's key (epoch 1).
 */
export async function contentRefusal(
  tx: Database,
  request: OpRequest,
): Promise<OpRefusal | undefined> {
  // A card copied or carried to another board takes its content with it, sealed for its old row and board: until the browser seals it anew for where it
  // goes (task 20.4, before new containers are sealed), a sealed card is neither cloned nor moved, and nothing is carried into a sealed board.
  if (request.op === 'card.clone' || request.op === 'card.moveToBoard') {
    const t = tablesOf(tx);
    const from = await found(
      tx,
      sql`SELECT b.id AS id, b.key_epoch AS epoch FROM ${t.card} c JOIN ${t.board} b ON b.id = c.board_id WHERE c.id = ${request.id}`,
    );
    if (from?.epoch != null) return 'invalid';
    if (request.op === 'card.moveToBoard') {
      const to = await found(
        tx,
        sql`SELECT id, key_epoch AS epoch FROM ${t.board} WHERE id = ${request.boardId}`,
      );
      if (to?.epoch != null) return 'invalid';
    }
    return undefined;
  }
  const args = SEALED_ARGS[request.op];
  if (!args) return undefined;
  const values = request as unknown as Record<string, unknown>;
  // A sealed board names its first list itself: one the server named would be plain text in it.
  if (request.op === 'board.create' && request.key && request.backlogName === undefined)
    return 'invalid';
  for (const each of args) {
    const value = values[each.arg];
    if (typeof value !== 'string' || value === '') continue;
    const row = values[each.row];
    if (typeof row !== 'string') continue;
    const container = await containerOf(tx, request, each.scope, each.table, row);
    if (!container) continue;
    const sealed = readSealed(value);
    if (container.epoch === null) {
      if (sealed) return 'invalid';
      continue;
    }
    if (!sealed) return 'invalid';
    const { target } = sealed;
    if (
      target.scope !== each.scope ||
      target.scopeId !== container.id ||
      target.table !== each.table ||
      target.row !== row ||
      target.column !== each.column
    )
      return 'invalid';
    if (sealed.epoch !== container.epoch) return 'stale';
  }
  return undefined;
}

interface Container {
  readonly id: string;
  readonly epoch: number | null;
}

const epochOf = (value: number | string | null | undefined) =>
  value === null || value === undefined ? null : Number(value);

async function containerOf(
  tx: Database,
  request: OpRequest,
  scope: 'workspace' | 'board',
  table: string,
  row: string,
): Promise<Container | undefined> {
  const t = tablesOf(tx);
  // A new workspace or board: sealed if its creator sent its key.
  if (request.op === 'workspace.create' || request.op === 'board.create')
    return { id: request.id, epoch: request.key ? request.key.epoch : null };
  if (scope === 'workspace')
    return found(tx, sql`SELECT id, key_epoch AS epoch FROM ${t.workspace} WHERE id = ${row}`);
  if (table === 'board')
    return found(tx, sql`SELECT id, key_epoch AS epoch FROM ${t.board} WHERE id = ${row}`);
  const boardOfRow: Record<string, SQL> = {
    board_list: sql`SELECT board_id AS id FROM ${t.boardList} WHERE id = ${row}`,
    card: sql`SELECT board_id AS id FROM ${t.card} WHERE id = ${row}`,
    label: sql`SELECT board_id AS id FROM ${t.label} WHERE id = ${row}`,
    checklist_item: sql`SELECT board_id AS id FROM ${t.checklistItem} WHERE id = ${row}`,
    comment: sql`SELECT board_id AS id FROM ${t.comment} WHERE id = ${row}`,
  };
  const existing = boardOfRow[table];
  let boardId = existing ? (await dbGet<{ id: string }>(tx, existing))?.id : undefined;
  // A new row: the board the operation puts it on.
  if (!boardId) boardId = await boardOfNew(tx, request);
  if (!boardId) return undefined;
  return found(tx, sql`SELECT id, key_epoch AS epoch FROM ${t.board} WHERE id = ${boardId}`);
}

async function boardOfNew(tx: Database, request: OpRequest): Promise<string | undefined> {
  const t = tablesOf(tx);
  const values = request as unknown as Record<string, unknown>;
  if (typeof values.boardId === 'string') return values.boardId;
  if (typeof values.listId === 'string')
    return (
      await dbGet<{ id: string }>(
        tx,
        sql`SELECT board_id AS id FROM ${t.boardList} WHERE id = ${values.listId}`,
      )
    )?.id;
  if (typeof values.cardId === 'string')
    return (
      await dbGet<{ id: string }>(
        tx,
        sql`SELECT board_id AS id FROM ${t.card} WHERE id = ${values.cardId}`,
      )
    )?.id;
  return undefined;
}

async function found(tx: Database, query: SQL): Promise<Container | undefined> {
  const row = await dbGet<{ id: string; epoch: number | string | null }>(tx, query);
  return row ? { id: row.id, epoch: epochOf(row.epoch) } : undefined;
}
