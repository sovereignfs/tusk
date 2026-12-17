import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountRoute } from '../access/route';
import { type TwoAccounts, twoAccounts } from '../access/two-accounts';
import { wrapAgeListKey } from '../cipher/age-list-key';
import { createIdentity } from '../cipher/identity';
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
  encryptionRewrapped,
  encryptionStatus,
} from './endpoint';
import {
  ageKeysRemaining,
  finishMove,
  finishRewrap,
  keepDeskKey,
  plainFor,
  plainRemaining,
  readEncryption,
} from './state';
import { applyMutation } from '../sync/apply';
import { card, list, mutation } from '../sync/test-support';

/**
 * `/api/encryption` (DESIGN.md §9, RFC 0001 §3.2, §7) with two real accounts: who may call it, that a Desk key is kept once and one way, that the server holds
 * it wrapped and refuses anything else, that two devices making one at once end with the first, that a plain Desk moves and a Desk of the old kind moves off
 * its age key only when no list key is left wrapped to it, and that the operator's mode does nothing yet.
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
  operatorEncryption: false,
  ...extra,
});
const routes = (extra: Partial<EncryptionDeps> = {}) => ({
  status: accountRoute(({ accountId }) => encryptionStatus(accountId, deps(extra)), t.deps),
  begin: accountRoute(
    ({ request, accountId }) => encryptionBegin(request, accountId, deps(extra)),
    t.deps,
  ),
  finish: accountRoute(({ accountId }) => encryptionFinish(accountId, deps(extra)), t.deps),
  rewrapped: accountRoute(({ accountId }) => encryptionRewrapped(accountId, deps(extra)), t.deps),
});
const post = (who: typeof t.ada | null, path: string, body?: unknown, headers = {}) =>
  t.request(who, path, { method: 'POST', ...(body === undefined ? {} : { body }), headers });

/** A list whose key is in the old form, wrapped to `recipient`, as a Desk of the old kind has. */
async function ageList(recipient: string) {
  return {
    table: 'desk_list' as const,
    id: crypto.randomUUID(),
    position: 'a0',
    fields: {
      title: { c: 'A'.repeat(40) },
      key: { v: await wrapAgeListKey(newListKey(), recipient) },
    },
  };
}

describe(`the Desk’s key (${leg})`, () => {
  it('is for someone signed in and from the app', async () => {
    const r = routes();
    expect((await r.status(t.request(null, '/api/encryption'))).status).toBe(401);
    expect((await r.begin(post(null, '/api/encryption/begin', {}))).status).toBe(401);
    expect((await r.finish(post(null, '/api/encryption/finish'))).status).toBe(401);
    expect((await r.rewrapped(post(null, '/api/encryption/rewrapped'))).status).toBe(401);
    const foreign = { origin: 'https://evil.example' };
    expect((await r.begin(post(t.ada, '/api/encryption/begin', {}, foreign))).status).toBe(403);
    expect(
      (await r.rewrapped(post(t.ada, '/api/encryption/rewrapped', undefined, foreign))).status,
    ).toBe(403);
  });

  it('starts plain with no key, keeps the Desk key once and starts the move, for one account only', async () => {
    const r = routes();
    expect(await (await r.status(t.request(t.ada, '/api/encryption'))).json()).toEqual({
      mode: 'none',
      deskKey: null,
      age: false,
      recipient: null,
      available: true,
    });
    const { wrapped } = await testKeys(t.ada.id);
    const kept = await r.begin(post(t.ada, '/api/encryption/begin', { deskKey: wrapped }));
    expect(kept.status).toBe(200);
    expect(await kept.json()).toEqual({
      mode: 'moving',
      deskKey: wrapped,
      age: false,
      recipient: null,
      available: true,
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
    const person = await createIdentity();
    for (const bad of [
      person.identity,
      person.recipient,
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
    expect(rows).not.toContain(person.identity);
  });

  it('does nothing yet in the operator’s mode, and refuses a key there', async () => {
    const r = routes({ operatorEncryption: true });
    expect(await (await r.status(t.request(t.grace, '/api/encryption'))).json()).toMatchObject({
      available: false,
    });
    const { wrapped } = await testKeys(t.grace.id);
    expect(
      (await r.begin(post(t.grace, '/api/encryption/begin', { deskKey: wrapped }))).status,
    ).toBe(403);
    expect((await r.finish(post(t.grace, '/api/encryption/finish'))).status).toBe(403);
    expect((await r.rewrapped(post(t.grace, '/api/encryption/rewrapped'))).status).toBe(403);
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

  describe('a Desk of the old kind, sealed to an age key', () => {
    /** As version 0.6 left one: sealed, the age recipient held, and its lists' keys wrapped to it. */
    async function oldDesk(owner: string) {
      const person = await createIdentity();
      const settings =
        database.dialect === 'postgres' ? postgresApp.accountSettings : sqliteApp.accountSettings;
      await dbAll(
        database,
        sql`INSERT INTO ${settings} (account_id, created_at, encryption, recipient) VALUES (${owner}, ${NOW}, 'personal', ${person.recipient}) RETURNING account_id`,
      );
      const lists = [await ageList(person.recipient), await ageList(person.recipient)];
      await applyMutation(database, owner, mutation(...lists), {
        now: NOW,
        plain: 'refuse',
        ageKeys: true,
      });
      return { person, lists };
    }

    it('keeps its mode when its Desk key is kept, and says the age key is needed', async () => {
      const owner = crypto.randomUUID();
      const { person } = await oldDesk(owner);
      const kept = await keepDeskKey(database, owner, (await testKeys(owner)).wrapped, 1);
      expect(kept).toMatchObject({
        ok: true,
        state: { mode: 'personal', recipient: person.recipient },
      });
      expect(await ageKeysRemaining(database, owner)).toBe(2);
    });

    it('moves off the age key only when no list key is left wrapped to it, and then takes none in the old form', async () => {
      const owner = crypto.randomUUID();
      const { person, lists } = await oldDesk(owner);
      expect(await finishRewrap(database, owner)).toEqual({ ok: false, reason: 'no_desk_key' });
      const keys = await testKeys(owner);
      await keepDeskKey(database, owner, keys.wrapped, 1);
      const rewrap = async (id: string) => ({
        table: 'desk_list' as const,
        id,
        fields: { key: { v: await wrapListKey(newListKey(), keys.deskKey, id) } },
      });
      const options = { now: NOW, plain: 'refuse' as const, ageKeys: true };
      // A list key may change once, from the old form to the Desk key's; never back, and never to another key under the Desk key.
      const [first, second] = lists as [(typeof lists)[0], (typeof lists)[0]];
      expect(
        (await applyMutation(database, owner, mutation(await rewrap(first.id)), options)).status,
      ).toBe('applied');
      expect(await finishRewrap(database, owner)).toEqual({
        ok: false,
        reason: 'age_remains',
        remaining: 1,
      });
      expect(
        (await applyMutation(database, owner, mutation(await rewrap(first.id)), options)).status,
      ).toBe('refused');
      const back = {
        table: 'desk_list' as const,
        id: first.id,
        fields: { key: { v: await wrapAgeListKey(newListKey(), person.recipient) } },
      };
      expect((await applyMutation(database, owner, mutation(back), options)).status).toBe(
        'refused',
      );
      expect(
        (await applyMutation(database, owner, mutation(await rewrap(second.id)), options)).status,
      ).toBe('applied');
      expect(await finishRewrap(database, owner)).toMatchObject({
        ok: true,
        state: { recipient: null, deskKey: keys.wrapped },
      });
      // Off the age key, the account takes no list key in the old form, new or changed.
      const after = { now: NOW, plain: 'refuse' as const };
      expect(
        (await applyMutation(database, owner, mutation(await ageList(person.recipient)), after))
          .status,
      ).toBe('refused');
      // And an account that never had one takes none either.
      expect(
        (
          await applyMutation(
            database,
            crypto.randomUUID(),
            mutation(await ageList(person.recipient)),
            { now: NOW },
          )
        ).status,
      ).toBe('refused');
    });

    it('through the route: 409 while a list key is in the old form, then 200, then the same success', async () => {
      const r = routes();
      const owner = t.ada.id;
      // Ada's Desk key was kept above; her Desk is made one of the old kind here, with one list.
      const person = await createIdentity();
      const settings =
        database.dialect === 'postgres' ? postgresApp.accountSettings : sqliteApp.accountSettings;
      await dbAll(
        database,
        sql`UPDATE ${settings} SET recipient = ${person.recipient} WHERE account_id = ${owner} RETURNING account_id`,
      );
      const old = await ageList(person.recipient);
      await applyMutation(database, owner, mutation(old), { now: NOW, ageKeys: true });
      expect(await (await r.status(t.request(t.ada, '/api/encryption'))).json()).toMatchObject({
        age: true,
        recipient: person.recipient,
      });
      const refused = await r.rewrapped(post(t.ada, '/api/encryption/rewrapped'));
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({ code: 'AGE_REMAINS', remaining: 1 });
      const keys = await testKeys(owner);
      await applyMutation(
        database,
        owner,
        mutation({
          table: 'desk_list' as const,
          id: old.id,
          fields: { key: { v: await wrapListKey(newListKey(), keys.deskKey, old.id) } },
        }),
        { now: NOW, ageKeys: true },
      );
      const done = await r.rewrapped(post(t.ada, '/api/encryption/rewrapped'));
      expect(done.status).toBe(200);
      expect(await done.json()).toMatchObject({ age: false, recipient: null });
      expect((await r.rewrapped(post(t.ada, '/api/encryption/rewrapped'))).status).toBe(200);
    });
  });
});
