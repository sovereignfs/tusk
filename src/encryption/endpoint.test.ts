import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountRoute } from '../access/route';
import { type TwoAccounts, twoAccounts } from '../access/two-accounts';
import { newListKey, wrapListKey } from '../cipher/list-key';
import { testKeys } from '../cipher/test-keys';
import type { Database } from '../db/client';
import { dbAll } from '../db/exec';
import * as postgresApp from '../db/schema/postgres/app';
import * as sqliteApp from '../db/schema/sqlite/app';
import { testTarget } from '../db/test-support';
import { RateLimiter } from '../limits/rate';
import { openStoreBesideAuth } from '../sync/test-support';
import {
  type EncryptionDeps,
  encryptionBegin,
  encryptionFinish,
  encryptionStatus,
} from './endpoint';
import { finishMove, keepDeskKey, plainFor, plainRemaining, readEncryption } from './state';
import { applyMutation } from '../sync/apply';
import { card, list, mutation } from '../sync/test-support';

/**
 * `/api/encryption` (DESIGN.md §9, RFC 0001 §3.2, §7) with two real accounts: who may call it, that a Desk key is kept once and one way, that the server holds
 * it wrapped and refuses anything else, that two devices making one at once end with the first, and that a plain Desk moves.
 * A list key in the old form, an age file, is refused (task 20.6).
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
  await t.close();
  await close();
});

const NOW = 1_800_000_000_000;
const deps = (extra: Partial<EncryptionDeps> = {}): EncryptionDeps => ({
  database,
  limiter: { take: async () => ({ ok: true }) },
  now: () => NOW,
  ...extra,
});
const routes = (extra: Partial<EncryptionDeps> = {}) => ({
  status: accountRoute(({ accountId }) => encryptionStatus(accountId, deps(extra)), t.deps),
  begin: accountRoute(
    ({ request, accountId }) => encryptionBegin(request, accountId, deps(extra)),
    t.deps,
  ),
  finish: accountRoute(({ accountId }) => encryptionFinish(accountId, deps(extra)), t.deps),
});
const post = (who: typeof t.ada | null, path: string, body?: unknown, headers = {}) =>
  t.request(who, path, { method: 'POST', ...(body === undefined ? {} : { body }), headers });

describe(`the Desk’s key (${leg})`, () => {
  it('is for someone signed in and from the app', async () => {
    const r = routes();
    expect((await r.status(t.request(null, '/api/encryption'))).status).toBe(401);
    expect((await r.begin(post(null, '/api/encryption/begin', {}))).status).toBe(401);
    expect((await r.finish(post(null, '/api/encryption/finish'))).status).toBe(401);
    const foreign = { origin: 'https://evil.example' };
    expect((await r.begin(post(t.ada, '/api/encryption/begin', {}, foreign))).status).toBe(403);
    expect((await r.finish(post(t.ada, '/api/encryption/finish', undefined, foreign))).status).toBe(
      403,
    );
  });

  it('starts plain with no key, keeps the Desk key once and starts the move, for one account only', async () => {
    const r = routes();
    expect(await (await r.status(t.request(t.ada, '/api/encryption'))).json()).toEqual({
      mode: 'none',
      deskKey: null,
    });
    const { wrapped } = await testKeys(t.ada.id);
    const kept = await r.begin(post(t.ada, '/api/encryption/begin', { deskKey: wrapped }));
    expect(kept.status).toBe(200);
    expect(await kept.json()).toEqual({
      mode: 'moving',
      deskKey: wrapped,
    });
    // Grace's Desk is not Ada's.
    expect(await (await r.status(t.request(t.grace, '/api/encryption'))).json()).toMatchObject({
      mode: 'none',
      deskKey: null,
    });
  });

  it('is one key: the same again is the same success, another is 409 with the one that stands, and nothing changes', async () => {
    const r = routes();
    const { wrapped } = await testKeys(t.grace.id);
    expect(
      (await r.begin(post(t.grace, '/api/encryption/begin', { deskKey: wrapped }))).status,
    ).toBe(200);
    expect(
      (await r.begin(post(t.grace, '/api/encryption/begin', { deskKey: wrapped }))).status,
    ).toBe(200);
    const other = (await testKeys(t.grace.id)).wrapped;
    const refused = await r.begin(post(t.grace, '/api/encryption/begin', { deskKey: other }));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'ALREADY_SET_UP', deskKey: wrapped });
    expect((await readEncryption(database, t.grace.id)).deskKey).toBe(wrapped);
  });

  it('ends with one key when two devices make one at once, and both are told which', async () => {
    const account = crypto.randomUUID();
    const [a, b] = [(await testKeys(account)).wrapped, (await testKeys(account)).wrapped];
    const results = await Promise.all([
      keepDeskKey(database, account, a, 1),
      keepDeskKey(database, account, b, 2),
    ]);
    expect(results.filter((each) => each.ok)).toHaveLength(1);
    const state = await readEncryption(database, account);
    expect([a, b]).toContain(state.deskKey);
    for (const each of results) if (!each.ok) expect(each).toMatchObject({ reason: 'already' });
  });

  it('holds a wrapped Desk key and refuses anything else', async () => {
    const r = routes();
    const fresh = crypto.randomUUID();
    const { wrapped } = await testKeys(fresh);
    for (const bad of [
      'AGE-SECRET-KEY-1QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ',
      '',
      wrapped.slice(0, -1),
      `${wrapped}A`,
      `${wrapped.slice(0, -1)}!`,
      5,
      null,
    ]) {
      const response = await r.begin(post(t.ada, '/api/encryption/begin', { deskKey: bad }));
      expect(response.status, JSON.stringify(bad)).toBe(400);
      if (typeof bad === 'string')
        expect((await keepDeskKey(database, fresh, bad, 1)).ok, bad).toBe(false);
    }
    const settings =
      database.dialect === 'postgres' ? postgresApp.accountSettings : sqliteApp.accountSettings;
    const rows = JSON.stringify(await dbAll(database, sql`SELECT * FROM ${settings}`));
    expect(rows).not.toContain('AGE-SECRET-KEY');
  });

  it('refuses what is not a request, and counts the tries', async () => {
    const r = routes();
    const raw = (body: string) =>
      new Request(t.request(t.ada, '/api/encryption/begin').url, {
        method: 'POST',
        headers: {
          origin: new URL(t.request(t.ada, '/api/encryption').url).origin,
          cookie: t.ada.client.cookieHeader(),
        },
        body,
      });
    expect((await r.begin(raw('{no'))).status).toBe(400);
    expect((await r.begin(raw('null'))).status).toBe(400);
    expect((await r.begin(raw(JSON.stringify({ deskKey: 'x'.repeat(2000) })))).status).toBe(413);
    const limited = routes({ limiter: new RateLimiter(database) });
    let last = 0;
    for (let n = 0; n < 25; n += 1)
      last = (await limited.finish(post(t.grace, '/api/encryption/finish'))).status;
    expect(last).toBe(429);
  });

  it('takes no plain content from a sealed account, and both while it is moving', () => {
    expect(plainFor('none')).toBe('check');
    expect(plainFor('moving')).toBe('check');
    expect(plainFor('personal')).toBe('refuse');
  });

  describe('moving a plain Desk', () => {
    it('goes from none to moving to personal, once, and a move that was not begun cannot be finished', async () => {
      const owner = crypto.randomUUID();
      const { wrapped } = await testKeys(owner);
      expect(await finishMove(database, owner)).toEqual({ ok: false, reason: 'not_moving' });
      expect(await keepDeskKey(database, owner, wrapped, 1)).toMatchObject({
        ok: true,
        state: { mode: 'moving', deskKey: wrapped },
      });
      expect(await finishMove(database, owner)).toMatchObject({
        ok: true,
        state: { mode: 'personal' },
      });
      // Finished, it is finished: the same answer, and it does not go back or take another key.
      expect(await finishMove(database, owner)).toMatchObject({ ok: true });
      expect((await keepDeskKey(database, owner, (await testKeys(owner)).wrapped, 4)).ok).toBe(
        false,
      );
      expect((await readEncryption(database, owner)).mode).toBe('personal');
    });

    it('does not finish while something is in the clear, and counts what is', async () => {
      const owner = crypto.randomUUID();
      const l = list({ title: 'In the clear' });
      await applyMutation(database, owner, mutation(l, card(l.id)), { now: NOW });
      expect(await plainRemaining(database, owner)).toBe(2);
      await keepDeskKey(database, owner, (await testKeys(owner)).wrapped, 1);
      expect(await finishMove(database, owner)).toEqual({
        ok: false,
        reason: 'plain_remains',
        remaining: 2,
      });
      expect((await readEncryption(database, owner)).mode).toBe('moving');
      // A list's key is plain, and is not content.
      const keys = await testKeys(owner);
      const id = crypto.randomUUID();
      const sealed = {
        table: 'desk_list' as const,
        id,
        position: 'a0',
        fields: {
          title: { c: 'A'.repeat(40) },
          key: { v: await wrapListKey(newListKey(), keys.deskKey, id) },
        },
      };
      const other = crypto.randomUUID();
      await applyMutation(database, other, mutation(sealed), { now: NOW });
      expect(await plainRemaining(database, other)).toBe(0);
    });
  });

  it('takes a list key only in the Desk key’s form: an age file (the old form) is refused', async () => {
    const old = {
      table: 'desk_list' as const,
      id: crypto.randomUUID(),
      position: 'a0',
      fields: { title: { c: 'A'.repeat(40) }, key: { v: 'Y'.repeat(330) } },
    };
    expect(
      await applyMutation(database, t.grace.id, mutation(old), { now: NOW, plain: 'refuse' }),
    ).toMatchObject({ status: 'refused' });
  });
});
