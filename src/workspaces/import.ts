import { sql } from 'drizzle-orm';
import type { Directory } from '../auth/directory';
import type { Database } from '../db/client';
import { dbAll, dbGet, transaction } from '../db/exec';
import { hasSealed, readSealed } from '../cipher/sealed-form';
import type { BoardPart, TuskExport, WorkspacePart } from '../portability/format';
import { write } from './activity';
import { WORKSPACE_LIMITS } from './format';
import { seal, sealText } from './content';
import { tablesOf } from './tables';
import { workspacesOf } from './can';

/**
 * Importing boards and workspaces (DESIGN.md §20.2), on the server, **in one transaction**: a file that fails, at any row, changes nothing. **It creates:**
 * every row has a new id and nothing is replaced or merged, so importing twice makes two copies. **Comments and activity are not written**: they stay in
 * the file as a record, and a new board's history starts with one row saying it was imported. **People are matched by address** to accounts here: someone
 * who is a member of the destination workspace is assigned and put on the board (as a member), and **anyone else is dropped and counted**; importing a
 * workspace adds no one to it. An archived card stays archived; the board is made open, since a board made by an import is not one that was put away.
 *
 * What the caller must have done before: read the file with `validateFile`, which the server does again, since it takes nothing from a browser on trust.
 */
export type ImportRefusal = 'not_found' | 'limit' | 'invalid';

/**
 * Whether a file's workspaces or boards hold anything sealed (RFC 0001 §5, task 20.5): a backup's are, until the browser opens them with the person's key.
 * The server cannot, and would keep the ciphertext as text, so such a file is refused before anything is written. A sealed Desk is the browser's.
 */
export const sealedIn = (file: Pick<TuskExport, 'board' | 'workspace' | 'workspaces'>): boolean =>
  hasSealed([file.board, file.workspace, file.workspaces]);

/**
 * **A part sealed in the browser** (task 20.5): for a person whose new workspaces and boards are sealed, the browser makes the import as it makes anything
 * new: fresh ids for every row, a fresh keyring for each workspace and board at epoch 1, every text sealed for its own row, and the person's record of the
 * keyring (`keyRecord`). The server takes such a part with its ids as given, holds each value to that form, as an operation's are held
 * (`content-check.ts`), and keeps the record; one without a record must hold nothing sealed. A value that is not where it says is `invalid`, and the
 * whole import with it.
 */
function holdTo(
  sealed: boolean,
  value: string | null,
  target: {
    scope: 'workspace' | 'board';
    scopeId: string;
    table: string;
    row: string;
    column: string;
  },
): void {
  if (value === null || value === '') return;
  const read = readSealed(value);
  if (!sealed) {
    if (read) throw new Refused('invalid');
    return;
  }
  if (
    !read ||
    read.epoch !== 1 ||
    read.target.scope !== target.scope ||
    read.target.scopeId !== target.scopeId ||
    read.target.table !== target.table ||
    read.target.row !== target.row ||
    read.target.column !== target.column
  )
    throw new Refused('invalid');
}

/** The importer's record of a sealed container's keyring, at epoch 1, kept as a create keeps it. */
async function keepRecord(
  tx: Database,
  scope: 'workspace' | 'board',
  scopeId: string,
  accountId: string,
  record: string,
  now: number,
): Promise<void> {
  await dbAll(
    tx,
    sql`INSERT INTO ${tablesOf(tx).contentKey} (scope, scope_id, account_id, epoch, record, created_at, updated_at)
        VALUES (${scope}, ${scopeId}, ${accountId}, 1, ${record}, ${now}, ${now}) RETURNING account_id`,
  );
}

export interface Imported {
  readonly workspaces: number;
  readonly boards: number;
  readonly cards: number;
  /** The people the file named as assigned that were not members of the destination, by distinct address. */
  readonly peopleDropped: number;
  /** The assignments dropped for it. */
  readonly assignmentsDropped: number;
}

class Refused extends Error {
  constructor(readonly code: ImportRefusal) {
    super(`refused: ${code}`);
  }
}

type Directory_ = Pick<Directory, 'idOfEmail'>;

/** The account for each address the boards assign, if an account here has it: asked outside the transaction, since the auth store may be another database. */
async function accountsFor(
  directory: Directory_,
  boards: readonly BoardPart[],
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const emails = new Set<string>();
  for (const board of boards)
    for (const list of board.lists)
      for (const card of list.cards)
        for (const person of card.assignees)
          if (person.email !== '') emails.add(person.email.toLowerCase());
  for (const email of emails) {
    const id = await directory.idOfEmail(email);
    if (id) found.set(email, id);
  }
  return found;
}

interface Counts {
  boards: number;
  cards: number;
  dropped: Set<string>;
  droppedAssignments: number;
}

/** One board into a workspace the asker is in, inside a transaction. */
async function insertBoard(
  tx: Database,
  accountId: string,
  workspaceId: string,
  board: BoardPart,
  accounts: ReadonlyMap<string, string>,
  members: ReadonlySet<string>,
  now: number,
  counts: Counts,
): Promise<void> {
  const t = tablesOf(tx);
  const sealed = board.keyRecord !== undefined;
  // A sealed part's rows keep the ids its values are sealed for; any other is given new ones.
  const idOf = (given: string) => (sealed ? given : crypto.randomUUID());
  const boardId = idOf(board.id);
  const at = (table: string, row: string, column: string) =>
    ({ scope: 'board', scopeId: boardId, table, row, column }) as const;
  holdTo(sealed, board.name, at('board', boardId, 'name'));
  holdTo(sealed, board.description, at('board', boardId, 'description'));
  const run = (query: ReturnType<typeof sql>) => dbAll(tx, query);
  await run(
    sql`INSERT INTO ${t.board} (id, workspace_id, name, color, description, visibility, archived_at, version, key_epoch, created_by, created_at, updated_at)
        VALUES (${boardId}, ${workspaceId}, ${sealText('board', boardId, 'name', board.name)}, ${board.color}, ${seal('board', boardId, 'description', board.description)}, ${board.visibility}, NULL, 1, ${sealed ? 1 : null}, ${accountId}, ${now}, ${now}) RETURNING id`,
  );
  if (board.keyRecord !== undefined)
    await keepRecord(tx, 'board', boardId, accountId, board.keyRecord, now);
  await run(
    sql`INSERT INTO ${t.boardMember} (board_id, account_id, workspace_id, role, created_at) VALUES (${boardId}, ${accountId}, ${workspaceId}, 'owner', ${now}) RETURNING account_id`,
  );

  const labelIds = new Map<string, string>();
  for (const label of board.labels) {
    const id = idOf(label.id);
    holdTo(sealed, label.name, at('label', id, 'name'));
    labelIds.set(label.id, id);
    await run(
      sql`INSERT INTO ${t.label} (id, board_id, name, color, created_at) VALUES (${id}, ${boardId}, ${sealText('label', id, 'name', label.name)}, ${label.color}, ${now}) RETURNING id`,
    );
  }
  const onBoard = new Set<string>([accountId]);
  for (const list of board.lists) {
    const listId = idOf(list.id);
    holdTo(sealed, list.name, at('board_list', listId, 'name'));
    await run(
      sql`INSERT INTO ${t.boardList} (id, board_id, name, position, created_at, updated_at) VALUES (${listId}, ${boardId}, ${sealText('board_list', listId, 'name', list.name)}, ${list.position}, ${now}, ${now}) RETURNING id`,
    );
    for (const card of list.cards) {
      const cardId = idOf(card.id);
      holdTo(sealed, card.title, at('card', cardId, 'title'));
      holdTo(sealed, card.description, at('card', cardId, 'description'));
      counts.cards += 1;
      await run(
        sql`INSERT INTO ${t.card} (id, board_id, list_id, title, description, due_date, due_time, due_end, position, archived_at, created_by, created_at, updated_at)
            VALUES (${cardId}, ${boardId}, ${listId}, ${sealText('card', cardId, 'title', card.title)}, ${seal('card', cardId, 'description', card.description === '' ? null : card.description)}, ${card.dueDate}, ${card.dueTime}, ${card.dueEnd}, ${card.position},
                    ${card.archived ? now : null}, ${accountId}, ${now}, ${now}) RETURNING id`,
      );
      for (const label of card.labels) {
        const id = labelIds.get(label);
        if (id)
          await run(
            sql`INSERT INTO ${t.cardLabel} (card_id, label_id, board_id) VALUES (${cardId}, ${id}, ${boardId}) RETURNING card_id`,
          );
      }
      for (const item of card.checklist) {
        const itemId = idOf(item.id);
        holdTo(sealed, item.title, at('checklist_item', itemId, 'title'));
        await run(
          sql`INSERT INTO ${t.checklistItem} (id, card_id, board_id, title, completed_at, position, created_at)
              VALUES (${itemId}, ${cardId}, ${boardId}, ${sealText('checklist_item', itemId, 'title', item.title)}, ${item.completedAt}, ${item.position}, ${now}) RETURNING id`,
        );
      }
      const assigned = new Set<string>();
      for (const person of card.assignees) {
        const email = person.email.toLowerCase();
        const account = accounts.get(email);
        if (!account || !members.has(account)) {
          if (email !== '') counts.dropped.add(email);
          counts.droppedAssignments += 1;
          continue;
        }
        if (assigned.has(account)) continue;
        assigned.add(account);
        if (!onBoard.has(account)) {
          onBoard.add(account);
          await run(
            sql`INSERT INTO ${t.boardMember} (board_id, account_id, workspace_id, role, created_at) VALUES (${boardId}, ${account}, ${workspaceId}, 'member', ${now}) RETURNING account_id`,
          );
        }
        await run(
          sql`INSERT INTO ${t.cardAssignee} (card_id, account_id, board_id, assigned_by, created_at) VALUES (${cardId}, ${account}, ${boardId}, ${accountId}, ${now}) RETURNING card_id`,
        );
      }
    }
  }
  await write(tx, accountId, boardId, null, 'board.imported', {}, now);
  counts.boards += 1;
}

async function membersOf(tx: Database, workspaceId: string): Promise<Set<string>> {
  const rows = await dbAll<{ accountId: string }>(
    tx,
    sql`SELECT account_id AS "accountId" FROM ${tablesOf(tx).workspaceMember} WHERE workspace_id = ${workspaceId}`,
  );
  return new Set(rows.map((row) => row.accountId));
}

async function boardsIn(tx: Database, workspaceId: string): Promise<number> {
  const row = await dbGet<{ n: number | string }>(
    tx,
    sql`SELECT COUNT(*) AS n FROM ${tablesOf(tx).board} WHERE workspace_id = ${workspaceId}`,
  );
  return Number(row?.n ?? 0);
}

/** A board, created in a workspace the asker is in. */
export async function importBoard(
  database: Database,
  directory: Directory_,
  accountId: string,
  workspaceId: string,
  board: BoardPart,
  now: number,
): Promise<{ ok: true; imported: Imported } | { ok: false; reason: ImportRefusal }> {
  const accounts = await accountsFor(directory, [board]);
  const counts: Counts = { boards: 0, cards: 0, dropped: new Set(), droppedAssignments: 0 };
  try {
    await transaction(database, async (tx) => {
      // The workspace is held, with the permission in the statement, as the operation that makes a board holds it: a workspace that is not theirs is not there.
      const held = await dbAll<{ id: string }>(
        tx,
        sql`UPDATE ${tablesOf(tx).workspace} SET updated_at = ${now} WHERE id = ${workspaceId} AND id IN ${workspacesOf(tx, accountId)} RETURNING id`,
      );
      if (held.length === 0) throw new Refused('not_found');
      if ((await boardsIn(tx, workspaceId)) >= WORKSPACE_LIMITS.boardsPerWorkspace)
        throw new Refused('limit');
      await insertBoard(
        tx,
        accountId,
        workspaceId,
        board,
        accounts,
        await membersOf(tx, workspaceId),
        now,
        counts,
      );
    });
  } catch (error) {
    if (error instanceof Refused) return { ok: false, reason: error.code };
    throw error;
  }
  return {
    ok: true,
    imported: {
      workspaces: 0,
      boards: counts.boards,
      cards: counts.cards,
      peopleDropped: counts.dropped.size,
      assignmentsDropped: counts.droppedAssignments,
    },
  };
}

/** Workspaces, each created with the asker as its owner and its boards in it. People are not added to them. */
export async function importWorkspaces(
  database: Database,
  directory: Directory_,
  accountId: string,
  workspaces: readonly WorkspacePart[],
  now: number,
): Promise<{ ok: true; imported: Imported } | { ok: false; reason: ImportRefusal }> {
  const accounts = await accountsFor(
    directory,
    workspaces.flatMap((w) => w.boards),
  );
  const counts: Counts = { boards: 0, cards: 0, dropped: new Set(), droppedAssignments: 0 };
  try {
    await transaction(database, async (tx) => {
      const t = tablesOf(tx);
      const made = await dbGet<{ n: number | string }>(
        tx,
        sql`SELECT COUNT(*) AS n FROM ${t.workspace} WHERE created_by = ${accountId}`,
      );
      if (Number(made?.n ?? 0) + workspaces.length > WORKSPACE_LIMITS.workspacesPerAccount)
        throw new Refused('limit');
      for (const workspace of workspaces) {
        const sealed = workspace.keyRecord !== undefined;
        const id = sealed ? workspace.id : crypto.randomUUID();
        holdTo(sealed, workspace.name, {
          scope: 'workspace',
          scopeId: id,
          table: 'workspace',
          row: id,
          column: 'name',
        });
        await dbAll(
          tx,
          sql`INSERT INTO ${t.workspace} (id, name, key_epoch, created_by, created_at, updated_at) VALUES (${id}, ${sealText('workspace', id, 'name', workspace.name)}, ${sealed ? 1 : null}, ${accountId}, ${now}, ${now}) RETURNING id`,
        );
        if (workspace.keyRecord !== undefined)
          await keepRecord(tx, 'workspace', id, accountId, workspace.keyRecord, now);
        await dbAll(
          tx,
          sql`INSERT INTO ${t.workspaceMember} (workspace_id, account_id, role, added_by, created_at) VALUES (${id}, ${accountId}, 'owner', ${accountId}, ${now}) RETURNING account_id`,
        );
        const members = new Set<string>([accountId]);
        for (const board of workspace.boards)
          await insertBoard(tx, accountId, id, board, accounts, members, now, counts);
      }
    });
  } catch (error) {
    if (error instanceof Refused) return { ok: false, reason: error.code };
    throw error;
  }
  return {
    ok: true,
    imported: {
      workspaces: workspaces.length,
      boards: counts.boards,
      cards: counts.cards,
      peopleDropped: counts.dropped.size,
      assignmentsDropped: counts.droppedAssignments,
    },
  };
}
