import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from './client';
import { dbAll } from './exec';
import { testTarget } from './test-support';
import * as postgresApp from './schema/postgres/app';
import * as sqliteApp from './schema/sqlite/app';
import { assertNoOldEncryption, oldEncryptionLeft } from './old-encryption';
import { tableOf } from '../sync/tables';
import { makeStore } from '../sync/test-support';
import { seedWorld } from '../workspaces/testing/roles';
import { tablesOf } from '../workspaces/tables';

/**
 * The start-up refusal of what this version cannot open (RFC 0001 amendment 3, task 20.6): data sealed under the operator key, in a workspace column or a Desk
 * row, and a Desk sealed with an age key. A database with none starts; one with any stops the server, naming where, and is not changed.
 */
const { leg } = testTarget();
let database: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ database, close } = await makeStore());
});
afterAll(async () => close());

const SEALED = `t1.${'0123456789abcdef'}.wrapped.payload`;

describe(`data sealed in an old way (${leg})`, () => {
  it('finds nothing on a database of this version, and lets it start', async () => {
    await seedWorld(database);
    expect(await oldEncryptionLeft(database)).toEqual([]);
    await expect(assertNoOldEncryption(database)).resolves.toBeUndefined();
  });

  it('finds a workspace column, a Desk row and an age-sealed Desk, says what to do, and changes nothing', async () => {
    const world = await seedWorld(database);
    const t = tablesOf(database);
    await dbAll(
      database,
      sql`UPDATE ${t.card} SET title = ${SEALED} WHERE id = ${world.cards.open} RETURNING id`,
    );
    const owner = crypto.randomUUID();
    await dbAll(
      database,
      sql`INSERT INTO ${tableOf(database, 'desk_list')} (id, owner_id, position, seq, created_at, fields)
          VALUES (${crypto.randomUUID()}, ${owner}, 'a0', 1, 1, ${JSON.stringify({ title: { o: SEALED, s: 1 } })}) RETURNING id`,
    );
    const settings =
      database.dialect === 'postgres' ? postgresApp.accountSettings : sqliteApp.accountSettings;
    await dbAll(
      database,
      sql`INSERT INTO ${settings} (account_id, created_at, recipient) VALUES (${owner}, 1, ${'age1qqqq'}) RETURNING account_id`,
    );

    expect(await oldEncryptionLeft(database)).toEqual([
      'card.title',
      'desk_list',
      'a Desk sealed with an age key',
    ]);
    const refusal = await assertNoOldEncryption(database).then(
      () => '',
      (error: Error) => error.message,
    );
    expect(refusal).toContain('card.title');
    expect(refusal).toContain('export');
    expect(refusal).not.toContain(SEALED);
    // Left as it was, for the version before to read.
    const [row] = await dbAll<{ title: string }>(
      database,
      sql`SELECT title FROM ${t.card} WHERE id = ${world.cards.open}`,
    );
    expect(row?.title).toBe(SEALED);
  });
});
