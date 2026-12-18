import { sql } from 'drizzle-orm';
import { readSealed } from '../cipher/sealed-form';
import type { Database } from '../db/client';
import { dbAll, dbGet } from '../db/exec';
import { boardsEditableBy } from './can';
import { open, openText } from './content';
import { type Carried, RESEAL_PAGE, type ResealRow } from './format';
import { tablesOf } from './tables';

/**
 * **A card carried to where its content is not sealed for** (task 20.4): moved to another board, or copied, while either board is sealed. Its title and
 * description, checklist items and comments keep the form they had, sealed for the board or the row they came from (or plain, from a board that was not
 * sealed), until the browser of an editor who holds both keys seals them anew for where they are (`card.reseal`). What is not in place is read from the
 * form alone, which says what a value was sealed for (`sealed-form.ts`), so the server never reads it.
 *
 * Its activity and the notices that name it are left as they were written: what they quote was said on the board it was on, and opens for whoever holds
 * that board's key (RFC 0001 §3.3: what someone could read, they could keep).
 */

/** Whether a stored value is where it should be: sealed for this board, table, row and column on a sealed board, and not sealed on one that is not. */
export function inPlace(
  value: string | null,
  where: { boardId: string; epoch: number | null; table: string; row: string; column: string },
): boolean {
  if (value === null || value === '') return true;
  const sealed = readSealed(value);
  if (where.epoch === null) return sealed === undefined;
  if (!sealed) return false;
  const { target } = sealed;
  return (
    target.scope === 'board' &&
    target.scopeId === where.boardId &&
    target.table === where.table &&
    target.row === where.row &&
    target.column === where.column
  );
}

/** What of a card is not in place, as it is stored (opened from the operator key, never from a person's): `undefined` for a card that is not there. */
export async function carriedRows(tx: Database, cardId: string): Promise<Carried | undefined> {
  const t = tablesOf(tx);
  const found = await dbGet<{
    boardId: string;
    epoch: number | string | null;
    title: string;
    description: string | null;
  }>(
    tx,
    sql`SELECT c.board_id AS "boardId", b.key_epoch AS epoch, c.title AS title, c.description AS description
        FROM ${t.card} c JOIN ${t.board} b ON b.id = c.board_id WHERE c.id = ${cardId}`,
  );
  if (!found) return undefined;
  const boardId = found.boardId;
  const epoch = found.epoch === null ? null : Number(found.epoch);
  const rows: ResealRow[] = [];
  const check = (
    table: ResealRow['table'],
    row: string,
    column: ResealRow['column'],
    value: string | null,
  ) => {
    if (value !== null && !inPlace(value, { boardId, epoch, table, row, column }))
      rows.push({ table, id: row, column, value });
  };
  check('card', cardId, 'title', openText('card', cardId, 'title', found.title));
  check('card', cardId, 'description', open('card', cardId, 'description', found.description));
  const items = await dbAll<{ id: string; title: string }>(
    tx,
    sql`SELECT id, title FROM ${t.checklistItem} WHERE card_id = ${cardId} ORDER BY position, id`,
  );
  for (const item of items)
    check(
      'checklist_item',
      item.id,
      'title',
      openText('checklist_item', item.id, 'title', item.title),
    );
  const comments = await dbAll<{ id: string; body: string }>(
    tx,
    sql`SELECT id, body FROM ${t.comment} WHERE card_id = ${cardId} ORDER BY created_at, id`,
  );
  for (const comment of comments)
    check('comment', comment.id, 'body', openText('comment', comment.id, 'body', comment.body));
  return { boardId, epoch, rows };
}

/** Marks a card carried while anything of it is not in place, and clears the mark once nothing is. */
export async function markCarried(tx: Database, cardId: string, now: number): Promise<number> {
  const t = tablesOf(tx);
  const left = (await carriedRows(tx, cardId))?.rows.length ?? 0;
  await dbAll(
    tx,
    left > 0
      ? sql`UPDATE ${t.card} SET carried_at = COALESCE(carried_at, ${now}) WHERE id = ${cardId} RETURNING id`
      : sql`UPDATE ${t.card} SET carried_at = NULL WHERE id = ${cardId} RETURNING id`,
  );
  return left;
}

/**
 * **What is left to seal of a carried card, for an editor of its board** (`GET /api/cards/<id>/carried`): a page of its values that are not in place, as they
 * are stored, and its board's epoch. Nothing for a card that is not carried; `undefined` for one that is not there, not on a board the caller edits, or not an
 * id, which reads as not found.
 */
export async function carriedFor(
  database: Database,
  accountId: string,
  cardId: string,
): Promise<Carried | undefined> {
  const t = tablesOf(database);
  const card = await dbGet<{ carried: number | string | null }>(
    database,
    sql`SELECT carried_at AS carried FROM ${t.card} WHERE id = ${cardId} AND board_id IN ${boardsEditableBy(database, accountId)}`,
  );
  if (!card) return undefined;
  const all = await carriedRows(database, cardId);
  if (!all) return undefined;
  if (card.carried === null) return { ...all, rows: [] };
  return { ...all, rows: all.rows.slice(0, RESEAL_PAGE) };
}
