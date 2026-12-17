import { randomBytes } from 'node:crypto';
import { is, sql } from 'drizzle-orm';
import { SQLiteTable, getTableConfig } from 'drizzle-orm/sqlite-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type TwoAccounts, twoAccounts } from '../access/two-accounts';
import { authDirectory } from '../auth/directory';
import { entryOf, ringOf } from '../crypto/keys';
import { putCredential } from '../crypto/store';
import type { Database } from '../db/client';
import { dbAll } from '../db/exec';
import * as sqliteSchema from '../db/schema/sqlite';
import { AUTH_TABLES, LEGACY_AUTH_TABLES, testTarget } from '../db/test-support';
import { RateLimiter } from '../limits/rate';
import { purge } from '../sync/purge';
import { applyMutation } from '../sync/apply';
import { card, check, list, openStoreBesideAuth, mutation, series } from '../sync/test-support';
import { sealText } from '../workspaces/content';
import type { Op } from '../workspaces/format';
import { applyOp } from '../workspaces/apply';
import { vaultOf } from '../appkey/server/vault';
import { deletePerson } from './people';
import { leaveAllWorkspaces, previewLeaving } from '../workspaces/person';
import { tablesOf } from '../workspaces/tables';

/**
 * Deleting an account (DESIGN.md §22), on two real accounts and every table. **The test that keeps the routine whole:** it asks the schema for its tables, and a
 * table that is in none of the three lists below fails it, so a new table that holds something of a person cannot be added without deciding what becomes of
 * it. Then it seeds a row of each table for the person and for a second person who shares a workspace and a board with them, runs the routine (twice), and finds
 * nothing of the first where it is deleted, what is shared handed on or kept, and everything of the second intact.
 */
const { leg } = testTarget();

/** Tables whose rows are the person's, and go with them. */
const GOES = [
  'account_settings',
  'desk_list',
  'desk_card',
  'desk_check',
  'desk_series',
  'applied_mutation',
  'tombstone',
  'rate_bucket',
  'credential',
  'backup_connection',
  'push_subscription',
  'reminder_slot',
  'workspace_member',
  'board_member',
  'card_assignee',
  'notice',
  'content_key',
  'content_grant',
  'content_link',
];
/** Tables of shared work: their rows stay when the person goes (they name who made them by an id that no longer answers to a name), unless the whole workspace goes. */
const STAYS = [
  'workspace',
  'board',
  'board_list',
  'card',
  'label',
  'card_label',
  'checklist_item',
  'comment',
  'activity',
  'publication',
];
/** Tables that are about something else than a person. */
const NOT_A_PERSON: string[] = [];

/** The auth store's tables, `@sovereignfs/auth`'s since the move, and what deleting a person does to each. */
const DECIDED_AUTH: Record<string, string> = {
  users: 'deleted',
  sessions: 'deleted',
  accounts: 'deleted',
  verifications: 'deleted, found by the address',
  two_factors: 'deleted',
  passkeys: 'deleted',
  sv_key_secrets: 'a session’s, deleted with the account’s sessions',
  sv_core_sign_ins: 'a session’s, deleted with the account’s sessions',
  sv_legacy_passwords: 'deleted',
  rate_limits:
    'keyed by address or by a hash of it, not by person, and swept when its window is over: not an account’s',
  sv_core_notices: 'core’s notices by their jti, kept until they expire: no person’s',
  sv_sessions: 'sign-ins through core still pending, which run out: no account’s yet',
  sv_tokens: 'a person’s refresh token from core, by their sub: deleted',
  sv_key_apps: 'a person’s keys for Tusk in its vault (RFC 0001 §3.1): deleted',
  sv_key_settings: 'the vault’s settings, its id the salt of the sign-in value: no person’s',
  sv_key_accounts: 'a person’s keys in Tusk’s vault: deleted',
  sv_key_wraps: 'the ways in to a person’s keys in Tusk’s vault: deleted',
  sv_auth_adoption: 'the record of the move: no person’s',
  sv_auth_migrations: 'a migration history: no person’s',
  sv_core_sign_in_migrations: 'a migration history: no person’s',
  tusk_sdk_store_migrations: 'a migration history: no person’s',
  sv_key_migrations: 'a migration history: no person’s',
};

let t: TwoAccounts;
let database: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  t = await twoAccounts();
  ({ database, close } = await openStoreBesideAuth());
});
afterAll(async () => {
  await t.close();
  await close();
});

const NOW = 1_800_000_000_000;
const id = () => crypto.randomUUID();
const directory = () => authDirectory(t.auth.store);

async function run(accountId: string, op: Op) {
  const result = await applyOp(database, accountId, { opId: id(), ...op } as never, {
    now: NOW,
    directory: directory(),
  });
  if (result.status !== 'applied') throw new Error(`${op.op} was refused: ${result.code}`);
}
const count = async (table: string, where: string): Promise<number> =>
  Number(
    (
      await dbAll<{ n: number | string }>(
        database,
        sql.raw(
          `SELECT COUNT(*) AS n FROM ${database.dialect === 'postgres' ? `tusk.${table}` : table} WHERE ${where}`,
        ),
      )
    )[0]?.n ?? 0,
  );
/** A table of the sign-in store, named as its dialect does (a schema of its own on PostgreSQL). */
const authTable = (name: string): string =>
  t.auth.database.dialect === 'postgres' ? `"tusk_auth"."${name}"` : `"${name}"`;
const authCount = async (table: string, where: string): Promise<number> =>
  Number(
    (
      await dbAll<{ n: number | string }>(
        t.auth.database,
        sql.raw(`SELECT COUNT(*) AS n FROM ${authTable(table)} WHERE ${where}`),
      )
    )[0]?.n ?? 0,
  );
/** A time as the sign-in store holds it: a date on PostgreSQL, milliseconds in SQLite. */
const authTime = (ms: number): Date | number =>
  t.auth.database.dialect === 'postgres' ? new Date(ms) : ms;

describe(`the auth store's tables (${leg})`, () => {
  it('are each decided', () => {
    expect([...AUTH_TABLES].sort()).toEqual(Object.keys(DECIDED_AUTH).sort());
  });
});

describe(`the tables (${leg})`, () => {
  it('are each decided: they go with the person, they stay as shared work, or they are not about a person', () => {
    // The app store's; the frozen auth schema in it is the store before the move, whose tables the package's replaced.
    const legacy = new Set(LEGACY_AUTH_TABLES);
    const names = Object.values(sqliteSchema)
      .filter((each) => is(each, SQLiteTable))
      .map((each) => getTableConfig(each as SQLiteTable).name)
      .filter((name) => !legacy.has(name));
    expect(names.length).toBeGreaterThan(20);
    const decided = new Set([...GOES, ...STAYS, ...NOT_A_PERSON]);
    expect(
      names.filter((name) => !decided.has(name)),
      'a table nobody decided about',
    ).toEqual([]);
    expect(
      [...decided].filter((name) => !names.includes(name)),
      'a table that is not there',
    ).toEqual([]);
  });
});

describe(`deleting a person (${leg})`, () => {
  it('leaves nothing of them where it goes, hands on what they alone owned, deletes what has nobody else, keeps what is shared, and leaves the other person whole', async () => {
    const [ada, grace] = [t.ada.id, t.grace.id];
    // Ada's Desk, with a list that was deleted and purged (a tombstone).
    const gone = list({ title: 'Gone' });
    const home = list({ title: 'Home' });
    const c = card(home.id);
    await applyMutation(database, ada, mutation(gone, home, c, check(c.id), series(home.id)), {
      now: NOW,
    });
    await applyMutation(
      database,
      ada,
      mutation({ table: 'desk_list', id: gone.id, deleted: true }),
      { now: NOW + 1 },
    );
    await purge(database, NOW + 30 * 86_400_000);
    // Grace's Desk, to be left whole.
    const mine = list({ title: 'Grace home' });
    await applyMutation(database, grace, mutation(mine, card(mine.id)), { now: NOW });
    // A token for a backup, a connection, and counters.
    const ring = ringOf(entryOf(randomBytes(32)).key);
    if (!ring) throw new Error('no ring');
    for (const who of [ada, grace]) {
      await putCredential(
        database,
        ring,
        { id: `backup:${who}`, accountId: who, purpose: 'github-token' },
        'github_pat_PLANTED_TOKEN',
        NOW,
      );
      await dbAll(
        database,
        sql`INSERT INTO ${sqliteSchema.backupConnection} (account_id, kind, repository, branch, credential_id, created_at) VALUES (${who}, 'token', 'o/r', 'main', ${`backup:${who}`}, ${NOW}) RETURNING account_id`,
      );
      await dbAll(
        database,
        sql`INSERT INTO ${sqliteSchema.pushSubscription} (id, account_id, endpoint, credential_id, created_at) VALUES (${`push:${who}`}, ${who}, ${`https://push.example/${who}`}, ${`push-key:${who}`}, ${NOW}) RETURNING id`,
      );
      await dbAll(
        database,
        sql`INSERT INTO ${sqliteSchema.reminderSlot} (account_id, at, claimed_at) VALUES (${who}, ${NOW}, NULL) RETURNING at`,
      );
      await new RateLimiter(database).take(`ops:${who}`, { limit: 10, windowMs: 60_000 });
    }
    await dbAll(
      t.auth.database,
      sql`INSERT INTO ${sql.raw(authTable('verifications'))} (id, identifier, value, expires_at, created_at, updated_at) VALUES (${id()}, ${t.ada.email}, 'x', ${authTime(NOW)}, ${authTime(NOW)}, ${authTime(NOW)}) RETURNING id`,
    );

    for (const [table, columns, values] of [
      ['two_factor', 'id, secret, backup_codes, user_id', `'tf1', 's', 'b', '${ada}'`],
      [
        'passkey',
        'id, public_key, user_id, credential_id, counter, device_type, backed_up',
        `'pk1', 'k', '${ada}', 'c', 0, 'singleDevice', ${t.auth.database.dialect === 'postgres' ? 'false' : '0'}`,
      ],
    ] as const)
      await dbAll(
        t.auth.database,
        sql.raw(
          `INSERT INTO ${authTable(table === 'passkey' ? 'passkeys' : 'two_factors')} (${columns}) VALUES (${values}) RETURNING id`,
        ),
      );

    // Each signed in through core once: a Sovereign identity, and the refresh token kept for it (sealed; any text will do here).
    for (const who of [ada, grace]) {
      await dbAll(
        t.auth.database,
        sql`INSERT INTO ${sql.raw(authTable('accounts'))} (id, account_id, provider_id, user_id, created_at, updated_at) VALUES (${id()}, ${`sub-${who}`}, 'sovereign', ${who}, ${authTime(NOW)}, ${authTime(NOW)}) RETURNING id`,
      );
      await dbAll(
        t.auth.database,
        sql`INSERT INTO ${sql.raw(authTable('sv_tokens'))} (sub, sealed, fingerprint) VALUES (${`sub-${who}`}, 'sealed', 'f') RETURNING sub`,
      );
    }

    // Keys in Tusk's vault (RFC 0001 §3.1), for both: the account, a way in and the keys for Tusk. Records the vault would take, not real keys.
    const vault = vaultOf(t.auth.store);
    const b64 = () => randomBytes(32).toString('base64url');
    for (const who of [ada, grace]) {
      await vault.setUp(
        who,
        { suite: 1, unlockSalt: b64(), signingPublic: b64(), signingPrivate: '{"w":"x"}' },
        [{ way: 'password', id: 'password', record: '{"w":"x"}' }],
      );
      await vault.putApp(who, {
        clientId: 'tusk',
        appKey: '{"w":"x"}',
        identity: '{"w":"x"}',
        signature: randomBytes(64).toString('base64url'),
      });
    }

    // Shared work. W1: Ada alone owns it, Grace is in it. W2: Ada alone is in it. W3: Grace's, with Ada a member.
    const [w1, w2, w3] = [id(), id(), id()];
    const [b1, b2, b3] = [id(), id(), id()];
    await run(ada, {
      op: 'workspace.create',
      id: w1,
      name: 'Ada and Grace',
    });
    await run(ada, { op: 'member.add', workspaceId: w1, email: t.grace.email });
    await run(ada, {
      op: 'board.create',
      id: b1,
      workspaceId: w1,
      name: 'Shared board',
      color: '#2563eb',
    });
    await run(ada, {
      op: 'workspace.create',
      id: w2,
      name: 'Only Ada',
    });
    await run(ada, {
      op: 'board.create',
      id: b2,
      workspaceId: w2,
      name: 'Private board',
      color: '#16a34a',
    });
    await run(grace, {
      op: 'workspace.create',
      id: w3,
      name: 'Grace owns',
    });
    await run(grace, { op: 'member.add', workspaceId: w3, email: t.ada.email });
    await run(grace, {
      op: 'board.create',
      id: b3,
      workspaceId: w3,
      name: 'Grace board',
      color: '#dc2626',
    });
    await run(ada, { op: 'board.join', id: b3 });
    const lists = async (board: string) =>
      dbAll<{ id: string }>(
        database,
        sql`SELECT id FROM ${tablesOf(database).boardList} WHERE board_id = ${board}`,
      );
    const [l1, l2, l3] = [(await lists(b1))[0], (await lists(b2))[0], (await lists(b3))[0]];
    const [k1, k2, k3] = [id(), id(), id()];
    await run(ada, {
      op: 'card.create',
      id: k1,
      listId: l1?.id ?? '',
      title: 'Ada’s card',
      position: 'a0',
    });
    await run(ada, {
      op: 'card.create',
      id: k2,
      listId: l2?.id ?? '',
      title: 'Ada’s lonely card',
      position: 'a0',
    });
    await run(ada, {
      op: 'card.create',
      id: k3,
      listId: l3?.id ?? '',
      title: 'Ada’s card on Grace’s board',
      position: 'a0',
    });
    await run(ada, { op: 'boardMember.add', boardId: b1, accountId: grace });
    await run(ada, { op: 'card.assign', cardId: k1, accountId: grace });
    await run(grace, { op: 'card.assign', cardId: k1, accountId: ada });
    await run(grace, { op: 'card.assign', cardId: k3, accountId: ada });
    await run(ada, {
      op: 'comment.add',
      id: id(),
      cardId: k3,
      body: 'Ada commented here',
    } as never);
    await run(ada, { op: 'item.add', id: id(), cardId: k1, title: 'An item', position: 'a0' });
    await run(ada, { op: 'board.publish', id: b1 });

    // Each holds a record of the keys of what they made, as a sealed create keeps one (task 20.4): Ada of W1, B1 and W2, Grace of W3 and B3.
    for (const [who, scope, scopeId] of [
      [ada, 'workspace', w1],
      [ada, 'board', b1],
      [ada, 'workspace', w2],
      [grace, 'workspace', w3],
      [grace, 'board', b3],
    ] as const)
      await dbAll(
        database,
        sql`INSERT INTO ${tablesOf(database).contentKey} (scope, scope_id, account_id, epoch, record, created_at, updated_at)
            VALUES (${scope}, ${scopeId}, ${who}, 1, ${`rec_${'A'.repeat(40)}`}, ${NOW}, ${NOW}) RETURNING account_id`,
      );
    // Keys waiting to be handed on (task 20.4 slice (c)): to Ada and from her, by core and by link, and one of Grace's to someone else, which stays.
    const someone = crypto.randomUUID();
    const { contentGrant, contentLink } = tablesOf(database);
    for (const [to, from, scopeId] of [
      [ada, grace, w3],
      [grace, ada, w1],
      [someone, grace, w3],
    ] as const)
      await dbAll(
        database,
        sql`INSERT INTO ${contentGrant} (scope, scope_id, account_id, from_account_id, epoch, record, created_at)
            VALUES ('workspace', ${scopeId}, ${to}, ${from}, 1, ${`rec_${'A'.repeat(40)}`}, ${NOW}) RETURNING account_id`,
      );
    for (const [to, by, scopeId] of [
      [ada, grace, w3],
      [grace, ada, w1],
      [someone, grace, w3],
    ] as const)
      await dbAll(
        database,
        sql`INSERT INTO ${contentLink} (token_hash, scope, scope_id, account_id, created_by, epoch, record, expires_at, created_at)
            VALUES (${crypto.randomUUID()}, 'workspace', ${scopeId}, ${to}, ${by}, 1, ${`rec_${'A'.repeat(40)}`}, ${NOW + 1}, ${NOW}) RETURNING token_hash`,
      );
    const before = {
      graceDesk: await count('desk_list', `owner_id = '${grace}'`),
      graceCredential: await count('credential', `account_id = '${grace}'`),
      graceBuckets: await count('rate_bucket', `"key" = 'ops:${grace}'`),
    };
    expect(await count('content_key', `account_id = '${ada}'`)).toBe(3);
    expect(await count('notice', `account_id = '${ada}' OR actor_id = '${ada}'`)).toBeGreaterThan(
      0,
    );
    expect(
      (await previewLeaving(database, directory(), ada)).map((each) => [each.name, each.to]),
    ).toEqual([
      ['Ada and Grace', t.grace.id === grace ? 'Grace' : 'Grace'],
      ['Only Ada', null],
    ]);

    const deps = { database, authDatabase: t.auth.store, now: () => NOW + 31 * 86_400_000 };
    const done = await deletePerson(deps, ada);
    expect(done).toMatchObject({ workspacesPassed: 1, workspacesDeleted: 1 });
    // Run again: nothing is left to do, and nothing goes wrong.
    expect(await deletePerson(deps, ada)).toMatchObject({
      workspacesPassed: 0,
      workspacesDeleted: 0,
      workspacesLeft: 0,
    });

    // Nothing of Ada's where it goes.
    for (const [table, where] of [
      ['account_settings', `account_id = '${ada}'`],
      ['desk_list', `owner_id = '${ada}'`],
      ['desk_card', `owner_id = '${ada}'`],
      ['desk_check', `owner_id = '${ada}'`],
      ['desk_series', `owner_id = '${ada}'`],
      ['applied_mutation', `account_id = '${ada}'`],
      ['tombstone', `account_id = '${ada}'`],
      ['rate_bucket', `"key" LIKE '%:${ada}'`],
      ['credential', `account_id = '${ada}'`],
      ['backup_connection', `account_id = '${ada}'`],
      ['push_subscription', `account_id = '${ada}'`],
      ['reminder_slot', `account_id = '${ada}'`],
      ['workspace_member', `account_id = '${ada}'`],
      ['board_member', `account_id = '${ada}'`],
      ['card_assignee', `account_id = '${ada}'`],
      ['notice', `account_id = '${ada}' OR actor_id = '${ada}'`],
      ['content_key', `account_id = '${ada}'`],
      // W2 was Ada's alone, and went with her: so did every record of its keys.
      ['content_key', `scope_id = '${w2}'`],
      ['content_grant', `account_id = '${ada}' OR from_account_id = '${ada}'`],
      ['content_link', `account_id = '${ada}' OR created_by = '${ada}'`],
    ] as const)
      expect(await count(table, where), table).toBe(0);
    for (const [table, where] of [
      ['users', `id = '${ada}'`],
      ['sessions', `user_id = '${ada}'`],
      ['accounts', `user_id = '${ada}'`],
      ['verifications', `identifier = '${t.ada.email}'`],
      ['two_factors', `user_id = '${ada}'`],
      ['passkeys', `user_id = '${ada}'`],
      ['sv_tokens', `sub = 'sub-${ada}'`],
    ] as const)
      expect(await authCount(table, where), table).toBe(0);
    // Her keys are gone from the vault, every way in with them; Grace's are where they were.
    expect(await vault.read(ada)).toEqual({ sub: ada, waysIn: [] });
    expect(await vault.app(ada, 'tusk')).toBeUndefined();
    expect((await vault.read(grace)).account).toBeDefined();
    expect(await vault.app(grace, 'tusk')).toBeDefined();

    // The workspace she alone had with nobody else is gone with its boards and everything on them; the one she shared passed to Grace, who was told.
    expect(await count('workspace', `id = '${w2}'`)).toBe(0);
    expect(await count('board', `id = '${b2}'`)).toBe(0);
    expect(await count('card', `id = '${k2}'`)).toBe(0);
    expect(
      await count(
        'workspace_member',
        `workspace_id = '${w1}' AND account_id = '${grace}' AND role = 'owner'`,
      ),
    ).toBe(1);
    const told = await dbAll<{ kind: string; workspace: string | null; actor: string | null }>(
      database,
      sql`SELECT kind, workspace_id AS workspace, actor_id AS actor FROM ${tablesOf(database).notice} WHERE account_id = ${grace} AND kind = 'workspace_passed'`,
    );
    expect(told).toEqual([{ kind: 'workspace_passed', workspace: w1, actor: null }]);

    // What is shared stays: Ada's cards, comment and the board's publication and activity, now of no one who has a name. Grace's workspace is whole.
    expect(await count('card', `id IN ('${k1}', '${k3}')`)).toBe(2);
    expect(await count('comment', `card_id = '${k3}' AND author_id = '${ada}'`)).toBe(1);
    expect(await count('checklist_item', `card_id = '${k1}'`)).toBe(1);
    expect(await count('publication', `board_id = '${b1}'`)).toBe(1);
    expect(await count('activity', `actor_id = '${ada}'`)).toBeGreaterThan(0);
    expect(
      await count(
        'workspace_member',
        `workspace_id = '${w3}' AND account_id = '${grace}' AND role = 'owner'`,
      ),
    ).toBe(1);
    expect((await authDirectory(t.auth.store).profiles([ada])).size).toBe(0);

    // Grace is whole.
    expect(await count('desk_list', `owner_id = '${grace}'`)).toBe(before.graceDesk);
    expect(await count('credential', `account_id = '${grace}'`)).toBe(before.graceCredential);
    expect(await count('rate_bucket', `"key" = 'ops:${grace}'`)).toBe(before.graceBuckets);
    expect(await count('backup_connection', `account_id = '${grace}'`)).toBe(1);
    expect(await count('push_subscription', `account_id = '${grace}'`)).toBe(1);
    expect(await count('reminder_slot', `account_id = '${grace}'`)).toBe(1);
    expect(await count('content_key', `account_id = '${grace}'`)).toBe(2);
    expect(await count('content_grant', `from_account_id = '${grace}'`)).toBe(1);
    expect(await count('content_link', `created_by = '${grace}'`)).toBe(1);
    expect(await authCount('users', `id = '${grace}'`)).toBe(1);
    expect(await authCount('sessions', `user_id = '${grace}'`)).toBeGreaterThan(0);
    expect(await authCount('sv_tokens', `sub = 'sub-${grace}'`)).toBe(1);
  });

  it('hands a workspace to the member who has been in it longest, and tells only them', async () => {
    const [owner, early, late, middle] = [id(), id(), id(), id()];
    const w = id();
    const m = tablesOf(database);
    await dbAll(
      database,
      sql`INSERT INTO ${m.workspace} (id, name, created_by, created_at, updated_at) VALUES (${w}, ${sealText('workspace', w, 'name', 'Handed on')}, ${owner}, 1, 1) RETURNING id`,
    );
    for (const [who, role, at] of [
      [owner, 'owner', 1],
      [late, 'member', 300],
      [early, 'member', 50],
      [middle, 'member', 100],
    ] as const)
      await dbAll(
        database,
        sql`INSERT INTO ${m.workspaceMember} (workspace_id, account_id, role, added_by, created_at) VALUES (${w}, ${who}, ${role}, ${owner}, ${at}) RETURNING account_id`,
      );
    expect(await previewLeaving(database, { profiles: async () => new Map() }, owner)).toEqual([
      { workspaceId: w, name: 'Handed on', to: 'Someone' },
    ]);
    await leaveAllWorkspaces(database, owner, NOW);
    const owners = await dbAll<{ account: string }>(
      database,
      sql`SELECT account_id AS account FROM ${m.workspaceMember} WHERE workspace_id = ${w} AND role = 'owner'`,
    );
    expect(owners).toEqual([{ account: early }]);
    const told = await dbAll<{ account: string }>(
      database,
      sql`SELECT account_id AS account FROM ${m.notice} WHERE workspace_id = ${w}`,
    );
    expect(told).toEqual([{ account: early }]);
  });
});
