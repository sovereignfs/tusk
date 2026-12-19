import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountRoute } from '../access/route';
import { type Person, type TwoAccounts, twoAccounts } from '../access/two-accounts';
import type { Database } from '../db/client';
import { dbAll, dbGet } from '../db/exec';
import { testTarget } from '../db/test-support';
import { openStoreBesideAuth } from '../sync/test-support';
import { applyOp } from './apply';
import { boardsVisibleTo } from './can';
import {
  getKeyLink,
  getKeyRecords,
  grantsFor,
  linksMadeBy,
  recordsOf,
  needingNewEpoch,
  waitingFor,
} from './key-records';
import { dropExpiredLinks, tokenHash } from './key-ops';
import { KEY_RECORD, parseNewKey } from './keys';
import { tablesOf } from './tables';
import { ROLES, type Role, type World, reachable, seedWorld } from './testing/roles';
import { sealedFor } from './testing/sealed';
import { parseOp } from './validate';

/**
 * The records of workspace and board keys (RFC 0001 §3.3, task 20.4, slice (a)), on every form of the database: a create keeps its creator's record and the
 * container's first epoch, and a person is given their own records of what they can still reach, and no one else's. The records are opaque to the server, so
 * any text of the right form stands for one here.
 */
const { leg } = testTarget();
let t: TwoAccounts;
let database: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  t = await twoAccounts();
  ({ database, close } = await openStoreBesideAuth());
});
afterAll(async () => {
  await close();
  await t.close();
});

const NOW = 1_800_000_000_000;
const record = (who: string) => `rec_${who.replace(/-/g, '')}_${'A'.repeat(40)}`;
const op = (value: Record<string, unknown>) => {
  const parsed = parseOp({ opId: crypto.randomUUID(), ...value });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
};

describe(`a key's form (${leg})`, () => {
  it('takes a first key with its record, and refuses another epoch, another field, or what is not a record', () => {
    expect(parseNewKey(undefined)).toEqual({ ok: true, value: undefined });
    expect(parseNewKey({ epoch: 1, record: record('a') })).toMatchObject({ ok: true });
    for (const bad of [
      null,
      'key',
      [],
      { epoch: 2, record: record('a') },
      { epoch: 1 },
      { epoch: 1, record: 'short' },
      { epoch: 1, record: `${'A'.repeat(50)}!` },
      { epoch: 1, record: record('a'), extra: true },
    ])
      expect(parseNewKey(bad).ok, JSON.stringify(bad)).toBe(false);
    expect(KEY_RECORD.test(record('a'))).toBe(true);
    // Only the two creates take a key.
    expect(
      parseOp({
        opId: crypto.randomUUID(),
        op: 'workspace.rename',
        id: crypto.randomUUID(),
        name: 'x',
        key: { epoch: 1, record: record('a') },
      }).ok,
    ).toBe(false);
  });
});

describe(`a create keeps its creator's record (${leg})`, () => {
  it('makes a sealed workspace and board at epoch 1 with the creator their only holder, and a plain one with no epoch and no record', async () => {
    const ada = crypto.randomUUID();
    const sealed = crypto.randomUUID();
    const plain = crypto.randomUUID();
    const board = crypto.randomUUID();
    const backlog = crypto.randomUUID();
    const options = { now: NOW };
    expect(
      await applyOp(
        database,
        ada,
        op({
          op: 'workspace.create',
          id: sealed,
          name: sealedFor('workspace', sealed, 'workspace', sealed, 'name'),
          key: { epoch: 1, record: record('w') },
        }),
        options,
      ),
    ).toMatchObject({ status: 'applied' });
    expect(
      await applyOp(
        database,
        ada,
        op({ op: 'workspace.create', id: plain, name: 'Plain' }),
        options,
      ),
    ).toMatchObject({
      status: 'applied',
    });
    expect(
      await applyOp(
        database,
        ada,
        op({
          op: 'board.create',
          id: board,
          workspaceId: sealed,
          name: sealedFor('board', board, 'board', board, 'name'),
          color: '#16a34a',
          key: { epoch: 1, record: record('b') },
          backlogId: backlog,
          backlogName: sealedFor('board', board, 'board_list', backlog, 'name'),
        }),
        options,
      ),
    ).toMatchObject({ status: 'applied' });

    const { workspace, board: boardTable, contentKey } = tablesOf(database);
    const epochOf = async (table: typeof workspace | typeof boardTable, id: string) =>
      (
        await dbGet<{ key_epoch: number | string | null }>(
          database,
          sql`SELECT key_epoch FROM ${table} WHERE id = ${id}`,
        )
      )?.key_epoch;
    expect(Number(await epochOf(workspace, sealed))).toBe(1);
    expect(await epochOf(workspace, plain)).toBeNull();
    expect(Number(await epochOf(boardTable, board))).toBe(1);
    const kept = await dbAll<{ scope: string; scope_id: string; account_id: string }>(
      database,
      sql`SELECT scope, scope_id, account_id FROM ${contentKey} WHERE scope_id IN (${sealed}, ${plain}, ${board}) ORDER BY scope`,
    );
    expect(kept).toEqual([
      { scope: 'board', scope_id: board, account_id: ada },
      { scope: 'workspace', scope_id: sealed, account_id: ada },
    ]);
    expect(await recordsOf(database, ada)).toEqual(
      expect.arrayContaining([
        { scope: 'workspace', scopeId: sealed, epoch: 1, record: record('w') },
        { scope: 'board', scopeId: board, epoch: 1, record: record('b') },
      ]),
    );

    // A create that is refused (an id another account has) keeps no record either.
    const bob = crypto.randomUUID();
    expect(
      await applyOp(
        database,
        bob,
        op({
          op: 'workspace.create',
          id: sealed,
          name: sealedFor('workspace', sealed, 'workspace', sealed, 'name'),
          key: { epoch: 1, record: record('x') },
        }),
        options,
      ),
    ).toMatchObject({ status: 'refused' });
    expect(await recordsOf(database, bob)).toEqual([]);
  });
});

describe(`a person is given their own records of what they can reach (${leg})`, () => {
  let world: World;
  beforeAll(async () => {
    world = await seedWorld(database);
    const { contentKey } = tablesOf(database);
    const scopes = [
      ['workspace', world.workspace],
      ...Object.values(world.boards).map((id) => ['board', id] as const),
    ] as const;
    // Every role holds a record of every container, as if each had been given every key: what each is given back is then the permission alone.
    for (const role of ROLES)
      for (const [scope, id] of scopes)
        await dbAll(
          database,
          sql`INSERT INTO ${contentKey} (scope, scope_id, account_id, epoch, record, created_at, updated_at)
              VALUES (${scope}, ${id}, ${world.accounts[role]}, 1, ${record(`${role}${scope}`)}, ${NOW}, ${NOW}) RETURNING account_id`,
        );
  });

  it.each(ROLES)(
    '%s: the workspace if they are in it, the boards they can see, and only their own',
    async (role: Role) => {
      const account = world.accounts[role];
      const got = await recordsOf(database, account);
      const boards = await reachable(database, boardsVisibleTo, account);
      const inWorkspace = role !== 'outsider';
      expect(got.filter((each) => each.scope === 'workspace').map((each) => each.scopeId)).toEqual(
        inWorkspace ? [world.workspace] : [],
      );
      expect(
        got
          .filter((each) => each.scope === 'board')
          .map((each) => each.scopeId)
          .sort(),
      ).toEqual(boards.sort());
      for (const each of got) expect(each.record).toBe(record(`${role}${each.scope}`));
    },
  );
});

describe(`who may call the route (${leg})`, () => {
  it('refuses no session (401) and gives a signed-in person their own records, which is none yet', async () => {
    const get = accountRoute(({ accountId }) => getKeyRecords(accountId, database), t.deps);
    expect((await get(t.request(null, '/api/keys/content'))).status).toBe(401);
    const ok = await get(t.request(t.ada, '/api/keys/content'));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(await ok.json()).toEqual({
      records: [],
      grants: [],
      waiting: [],
      links: [],
      rekey: [],
    });
  });

  it('gives a link only to the one it was made for, before it runs out: anyone else, any other token, no session, is the same 404', async () => {
    const get = accountRoute(
      ({ accountId, params }) => getKeyLink(accountId, database, String(params.token ?? ''), NOW),
      t.deps,
    );
    const ask = (who: Person | null, token: string) =>
      get(t.request(who, `/api/keys/links/${token}`), {
        params: Promise.resolve({ token }),
      });
    // Ada has a workspace, sealed, and Grace is in it: a link to its keys is for her.
    const w = crypto.randomUUID();
    const { workspace, workspaceMember, contentLink } = tablesOf(database);
    await dbAll(
      database,
      sql`INSERT INTO ${workspace} (id, name, key_epoch, created_by, created_at, updated_at) VALUES (${w}, 'x', 1, ${t.ada.id}, ${NOW}, ${NOW}) RETURNING id`,
    );
    for (const [who, role] of [
      [t.ada.id, 'owner'],
      [t.grace.id, 'member'],
    ] as const)
      await dbAll(
        database,
        sql`INSERT INTO ${workspaceMember} (workspace_id, account_id, role, added_by, created_at) VALUES (${w}, ${who}, ${role}, ${t.ada.id}, ${NOW}) RETURNING account_id`,
      );
    const token = 'L'.repeat(43);
    const stale = 'S'.repeat(43);
    for (const [each, expires] of [
      [token, NOW + 1000],
      [stale, NOW - 1],
    ] as const)
      await dbAll(
        database,
        sql`INSERT INTO ${contentLink} (token_hash, scope, scope_id, account_id, created_by, epoch, record, expires_at, created_at)
            VALUES (${tokenHash(each)}, 'workspace', ${w}, ${t.grace.id}, ${t.ada.id}, 1, ${record('link')}, ${expires}, ${NOW}) RETURNING token_hash`,
      );
    const mine = await ask(t.grace, token);
    expect(mine.status).toBe(200);
    expect(await mine.json()).toEqual({
      link: { scope: 'workspace', scopeId: w, epoch: 1, record: record('link') },
    });
    expect((await ask(null, token)).status).toBe(401);
    for (const [who, each] of [
      [t.ada, token],
      [t.grace, stale],
      [t.grace, 'N'.repeat(43)],
      [t.grace, 'not-a-token'],
    ] as const)
      expect((await ask(who, each)).status, `${who.email} ${each}`).toBe(404);
    // The one that ran out is dropped by the hourly job; the open one stays.
    expect(await dropExpiredLinks(database, NOW)).toBeGreaterThanOrEqual(1);
    expect((await ask(t.grace, token)).status).toBe(200);
  });
});

describe(`keys handed on (${leg})`, () => {
  it('says who is waiting for a key a holder has, and stops once they have a record, a grant or a link of its epoch', async () => {
    const world = await seedWorld(database);
    const { board, contentKey } = tablesOf(database);
    const b = world.boards.privateBoard;
    await dbAll(database, sql`UPDATE ${board} SET key_epoch = 1 WHERE id = ${b} RETURNING id`);
    await dbAll(
      database,
      sql`INSERT INTO ${contentKey} (scope, scope_id, account_id, epoch, record, created_at, updated_at)
          VALUES ('board', ${b}, ${world.accounts.owner}, 1, ${record('o')}, ${NOW}, ${NOW}) RETURNING account_id`,
    );
    const waiting = async (who: string) =>
      (await waitingFor(database, who, NOW))
        .filter((each) => each.scopeId === b)
        .map((each) => each.accountId)
        .sort();
    // Who can read the private board: its workspace's owners and its members; the plain member and the outsider cannot.
    const readers = (['coOwner', 'boardMember'] as const)
      .map((role) => world.accounts[role])
      .sort();
    expect(await waiting(world.accounts.owner)).toEqual(readers);
    // Someone who holds no record of it is told of no one.
    expect(await waiting(world.accounts.coOwner)).toEqual([]);
    // Nor may they hand one on: they have nothing to hand, whatever they send.
    expect(
      await applyOp(
        database,
        world.accounts.coOwner,
        op({
          op: 'key.grant',
          scope: 'board',
          scopeId: b,
          accountId: world.accounts.boardMember,
          epoch: 1,
          record: record('forged'),
        }),
        { now: NOW },
      ),
    ).toMatchObject({ status: 'refused', code: 'not_found' });

    const run = (who: string, value: Record<string, unknown>) =>
      applyOp(database, who, op(value), { now: NOW });
    expect(
      await run(world.accounts.owner, {
        op: 'key.grant',
        scope: 'board',
        scopeId: b,
        accountId: world.accounts.coOwner,
        epoch: 1,
        record: record('g'),
      }),
    ).toMatchObject({ status: 'applied' });
    expect(
      await run(world.accounts.owner, {
        op: 'key.link',
        scope: 'board',
        scopeId: b,
        accountId: world.accounts.boardMember,
        token: world.workspace.replace(/-/g, '').padEnd(43, 'K'),
        epoch: 1,
        record: record('l'),
      }),
    ).toMatchObject({ status: 'applied' });
    expect(await waiting(world.accounts.owner)).toEqual([]);
    expect(await grantsFor(database, world.accounts.coOwner)).toEqual([
      {
        scope: 'board',
        scopeId: b,
        fromAccountId: world.accounts.owner,
        epoch: 1,
        record: record('g'),
      },
    ]);
    expect(
      (await linksMadeBy(database, world.accounts.owner, NOW)).map((each) => each.accountId),
    ).toEqual([world.accounts.boardMember]);
    // A grant under an older epoch than the board's is refused as stale; to someone who cannot read it, as not there.
    expect(
      await run(world.accounts.owner, {
        op: 'key.grant',
        scope: 'board',
        scopeId: b,
        accountId: world.accounts.outsider,
        epoch: 1,
        record: record('x'),
      }),
    ).toMatchObject({ status: 'refused', code: 'not_found' });

    // Keeping one's own record uses up what was waiting, and the person is no longer waiting.
    expect(
      await run(world.accounts.coOwner, {
        op: 'key.keep',
        scope: 'board',
        scopeId: b,
        epoch: 1,
        record: record('c'),
      }),
    ).toMatchObject({ status: 'applied' });
    expect(await grantsFor(database, world.accounts.coOwner)).toEqual([]);
    expect(
      await run(world.accounts.boardMember, {
        op: 'key.keep',
        scope: 'board',
        scopeId: b,
        epoch: 1,
        record: record('m'),
      }),
    ).toMatchObject({ status: 'applied' });
    expect(await linksMadeBy(database, world.accounts.owner, NOW)).toEqual([]);

    // A new epoch: everyone without a record of it is waiting again, and a record is never put back to an older epoch.
    await dbAll(database, sql`UPDATE ${board} SET key_epoch = 2 WHERE id = ${b} RETURNING id`);
    await dbAll(
      database,
      sql`UPDATE ${contentKey} SET epoch = 2 WHERE scope_id = ${b} AND account_id = ${world.accounts.owner} RETURNING account_id`,
    );
    expect(await waiting(world.accounts.owner)).toEqual(readers);
    expect(
      await run(world.accounts.owner, {
        op: 'key.keep',
        scope: 'board',
        scopeId: b,
        epoch: 1,
        record: record('old'),
      }),
    ).toMatchObject({ status: 'refused', code: 'stale' });
    expect(
      await run(world.accounts.owner, {
        op: 'key.grant',
        scope: 'board',
        scopeId: b,
        accountId: world.accounts.coOwner,
        epoch: 1,
        record: record('g'),
      }),
    ).toMatchObject({ status: 'refused', code: 'stale' });
  });
});

describe(`a new epoch when someone stops reading (${leg})`, () => {
  it('is asked of a holder once someone with the key can no longer read it, takes it from them alone, and is made once', async () => {
    const world = await seedWorld(database);
    const { board, contentKey, contentGrant } = tablesOf(database);
    const b = world.boards.privateBoard;
    const { owner, coOwner, boardMember } = world.accounts;
    await dbAll(database, sql`UPDATE ${board} SET key_epoch = 1 WHERE id = ${b} RETURNING id`);
    for (const who of [owner, coOwner, boardMember])
      await dbAll(
        database,
        sql`INSERT INTO ${contentKey} (scope, scope_id, account_id, epoch, record, created_at, updated_at)
            VALUES ('board', ${b}, ${who}, 1, ${record(who)}, ${NOW}, ${NOW}) RETURNING account_id`,
      );
    const run = (who: string, value: Record<string, unknown>) =>
      applyOp(database, who, op(value), { now: NOW });
    const rekey = async (who: string) =>
      (await needingNewEpoch(database, who)).filter((each) => each.scopeId === b);
    const rotate = (who: string, epoch: number) =>
      run(who, {
        op: 'key.rotate',
        scope: 'board',
        scopeId: b,
        epoch,
        record: record(`${who}${epoch}`),
      });

    // Everyone who holds it reads it: nothing to do, and nobody may move it on.
    expect(await rekey(owner)).toEqual([]);
    expect(await rotate(owner, 2)).toMatchObject({ status: 'refused', code: 'invalid' });

    // The board member is removed: the key is with someone who no longer reads it.
    expect(
      await run(owner, { op: 'boardMember.remove', boardId: b, accountId: boardMember }),
    ).toMatchObject({ status: 'applied' });
    expect(await rekey(owner)).toEqual([{ scope: 'board', scopeId: b, epoch: 1 }]);
    expect(await rekey(coOwner)).toEqual([{ scope: 'board', scopeId: b, epoch: 1 }]);
    expect(await rekey(boardMember)).toEqual([]);
    // A grant still waiting, under the old epoch, for someone who reads it.
    await dbAll(
      database,
      sql`INSERT INTO ${contentGrant} (scope, scope_id, account_id, from_account_id, epoch, record, created_at)
          VALUES ('board', ${b}, ${world.accounts.owner}, ${coOwner}, 1, ${record('g')}, ${NOW}) RETURNING account_id`,
    );

    // The owner's browser moves it on. The removed member's record goes, and so does what was waiting under the old epoch; the co-owner is waiting.
    expect(await rotate(owner, 2)).toMatchObject({ status: 'applied' });
    const held = await dbAll<{ account_id: string; epoch: number | string }>(
      database,
      sql`SELECT account_id, epoch FROM ${contentKey} WHERE scope_id = ${b} ORDER BY account_id`,
    );
    expect(held.map((row) => [row.account_id, Number(row.epoch)])).toEqual(
      [
        [owner, 2],
        [coOwner, 1],
      ].sort(),
    );
    expect(await grantsFor(database, owner)).toEqual([]);
    expect(
      (await waitingFor(database, owner, NOW))
        .filter((each) => each.scopeId === b)
        .map((each) => each.accountId),
    ).toEqual([coOwner]);
    expect(await rekey(owner)).toEqual([]);

    // The co-owner's browser had the same idea a moment later: refused as stale, and it is handed the new epoch instead.
    expect(await rotate(coOwner, 2)).toMatchObject({ status: 'refused', code: 'stale' });
    // Someone who does not read it cannot move it on, whatever they hold.
    expect(await rotate(boardMember, 3)).toMatchObject({ status: 'refused', code: 'not_found' });
  });
});
