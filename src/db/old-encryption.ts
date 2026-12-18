import { type SQL, sql } from 'drizzle-orm';
import type { Database } from './client';
import { dbGet } from './exec';
import { TABLES } from '../sync/format';
import { tableOf } from '../sync/tables';
import * as postgresApp from './schema/postgres/app';
import * as sqliteApp from './schema/sqlite/app';
import { CONTENT_COLUMNS, type ContentTable } from '../workspaces/content';
import { tablesOf } from '../workspaces/tables';

/**
 * **Data sealed in a way this version no longer reads** (RFC 0001 amendment 3, task 20.6), of two kinds:
 *
 * - **The operator key.** Until 0.6 an instance could run with `TUSK_DB_ENCRYPTION=on`, and the server then sealed content with its own key, as
 *   `t1.<16 hex of the key>.…`: in a workspace's content column, or as `{ "o": "t1.…" }` in a Desk row's fields.
 * - **An age key.** A Desk sealed before 0.7 with a person's own age key, whose list keys are wrapped to it (`account_settings.recipient` is set).
 *
 * Nothing here can open either, so a database that still holds one **stops the server at start-up**, saying what to do, rather than serving ciphertext as
 * text or a Desk that cannot open. It changes nothing, and the database is left as it was for the previous version to read.
 */
const SEALED = 't1.________________.%';

const TABLE_KEY: Record<ContentTable, keyof ReturnType<typeof tablesOf>> = {
  workspace: 'workspace',
  board: 'board',
  board_list: 'boardList',
  card: 'card',
  label: 'label',
  checklist_item: 'checklistItem',
  comment: 'comment',
  activity: 'activity',
  notice: 'notice',
};

async function any(database: Database, table: unknown, where: SQL): Promise<boolean> {
  const row = await dbGet(
    database,
    sql`SELECT 1 AS one FROM ${table as never} WHERE ${where} LIMIT 1`,
  );
  return row !== undefined;
}

/** The places that still hold a value sealed in an old way, by name: none on a database that never had either. */
export async function oldEncryptionLeft(database: Database): Promise<string[]> {
  const found: string[] = [];
  const tables = tablesOf(database);
  for (const [table, columns] of Object.entries(CONTENT_COLUMNS) as [
    ContentTable,
    readonly string[],
  ][])
    for (const column of columns)
      if (
        await any(database, tables[TABLE_KEY[table]], sql`${sql.raw(`"${column}"`)} LIKE ${SEALED}`)
      )
        found.push(`${table}.${column}`);
  for (const table of TABLES)
    if (await any(database, tableOf(database, table), sql`fields LIKE ${'%"o":"t1.%'}`))
      found.push(table);
  const settings =
    database.dialect === 'postgres' ? postgresApp.accountSettings : sqliteApp.accountSettings;
  if (await any(database, settings, sql`recipient IS NOT NULL`))
    found.push('a Desk sealed with an age key');
  return found;
}

/** Stops the server, through the caller, when anything is left sealed in an old way. */
export async function assertNoOldEncryption(database: Database): Promise<void> {
  const left = await oldEncryptionLeft(database);
  if (left.length === 0) return;
  throw new Error(
    `this database holds data sealed in a way this version of Tusk no longer reads: the operator key (TUSK_DB_ENCRYPTION) or an age key (in ${left.join(', ')}). ` +
      'Nothing was changed. Start the version you ran before, have each person export their data (Settings, Data, Export), then start this version on an ' +
      'empty database and import it.',
  );
}
