import { type Sovereign, type TokenStore, createSovereign } from '@sovereignfs/sdk';
import { type AppKeys, type MyKeys, appKeys } from '@sovereignfs/sdk/keys';
import { localVault } from '@sovereignfs/sdk/local-vault';
import { type FakeCore, createFakeCore, memorySessionStore } from '@sovereignfs/sdk/testing';
import { vaultRoute } from '@sovereignfs/sdk/vault';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KEY_SECRET_PATH } from '../appkey/paths';
import { vaultOf } from '../appkey/server/vault';
import { type TestAuth, makeAuth } from '../auth/test-support';
import {
  type KeyScope,
  type Keyring,
  latestEpoch,
  newKeyring,
  unwrapKeyring,
  wrapKeyring,
} from '../cipher/keyring';
import type { Database } from '../db/client';
import { dbAll } from '../db/exec';
import { testTarget } from '../db/test-support';
import { openStoreBesideAuth } from '../sync/test-support';
import { applyOp } from '../workspaces/apply';
import { type PeopleKeysDeps, myKeys, theirKeys } from '../workspaces/people-keys';
import { getKeyRecords, grantsFor, waitingFor } from '../workspaces/key-records';
import { tablesOf } from '../workspaces/tables';
import { parseOp } from '../workspaces/validate';
import { handOn } from './hand-on';

/**
 * **Keys handed on through core** (RFC 0001 §3.4, task 20.4 slice (c)), with real keys: each person's keys for Tusk are made as Tusk's vault makes them
 * (the SDK's `localVault`, over real sign-up requests), which is the same signed identity core keeps, and a fake core (`@sovereignfs/sdk/testing`) serves
 * them through the Core API. The browser's side is `handOn` with the SDK's `appKeys`, talking to Tusk's own routes and operations. What is tested is what
 * a person is promised: someone added is let in once a holder's Tusk is open; the server carries only what it cannot open; someone who has not opened Tusk
 * yet waits and is let in later; and nobody's keys are given to someone who is not handing them a key or being handed one.
 */
const { leg } = testTarget();
const PASSWORD = 'correct horse battery';
const CLIENT_ID = 'tusk';

let t: TestAuth;
let database: Database;
let close: () => Promise<void>;
let vaultId: string;
let fake: FakeCore;
let sovereign: Sovereign;
const tokens = new Map<string, string>();

beforeAll(async () => {
  t = await makeAuth({ signUp: 'open' });
  vaultId = await vaultOf(t.store).vaultId();
  ({ database, close } = await openStoreBesideAuth());
  fake = createFakeCore({ clientId: CLIENT_ID });
  // Each person's refresh token from core, as `sdkTokenStore` keeps it (sealed there; this test needs no seal).
  const tokenStore: TokenStore = {
    read: (sub) => tokens.get(sub),
    write: (sub, next, previous) => {
      if (tokens.get(sub) !== previous) return false;
      tokens.set(sub, next);
      return true;
    },
    lock: (_sub, work) => work(),
    delete: (sub) => void tokens.delete(sub),
  };
  sovereign = createSovereign({
    appUrl: t.settings.url,
    coreUrl: fake.url,
    clientId: fake.credentials.clientId,
    clientSecret: fake.credentials.clientSecret,
    fetch: fake.fetch,
    sessionStore: memorySessionStore(),
    tokenStore,
  });
});
afterAll(async () => {
  await close();
  await t.close();
});

/** Suite mode's: people's keys from core. */
const deps = (): PeopleKeysDeps => ({
  source: async () => ({ kind: 'core', sovereign }),
  authStore: async () => t.store,
  database: async () => database,
});
/** Standalone's: people's keys from Tusk's own vault, and no core at all. */
const alone = (): PeopleKeysDeps => ({
  source: async () => ({ kind: 'vault', vault: vaultOf(t.store), clientId: CLIENT_ID }),
  authStore: async () => t.store,
  database: async () => database,
});

let addresses = 0;

interface Someone {
  accountId: string;
  appKey: CryptoKey;
  keys: Omit<MyKeys, 'sub'>;
}

/**
 * A person who signed up and opened Tusk once: their keys made in their browser by the vault, and their Sovereign identity (`sub`, here their account id,
 * which their keys are signed for) on the account, as signing in through core leaves it.
 */
async function someone(name: string): Promise<Someone> {
  const client = t.client().from(`10.9.0.${++addresses}`);
  const origin = t.settings.url;
  const kept = new Map<string, unknown>();
  const vault = localVault({
    clientId: CLIENT_ID,
    vaultId,
    path: '/api/keys/vault',
    secretPath: KEY_SECRET_PATH,
    fetch: async (input, init) => {
      const url = new URL(String(input), origin);
      const request = new Request(url, {
        method: init?.method ?? 'GET',
        headers: {
          ...Object.fromEntries(new Headers(init?.headers)),
          origin,
          'sec-fetch-site': 'same-origin',
          cookie: client.cookieHeader(),
        },
        ...(init?.body ? { body: init.body } : {}),
      });
      if (url.pathname.startsWith('/api/auth/')) return t.auth.handler(request);
      const session = await t.auth.api.getSession({ headers: request.headers });
      if (!session) return new Response(null, { status: 401 });
      return vaultRoute(vaultOf(t.store), { origin })(request, session.user.id);
    },
    backend: {
      get: async (key) => kept.get(key),
      set: async (key, value) => void kept.set(key, value),
      delete: async (key) => void kept.delete(key),
    },
  });
  const email = `${name}-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const derived = await vault.derive(PASSWORD, email);
  const made = await client.postRaw('/api/auth/sign-up/email', {
    name,
    email,
    password: derived.signIn,
  });
  expect(made.status).toBe(200);
  expect(await vault.afterSignIn(derived.secret)).toBe('set-up');
  const opened = await vault.open();
  if (opened.state !== 'open') throw new Error('the key did not open');
  const { rows } = await t.store.run('SELECT id FROM users WHERE email = ?', [email]);
  const accountId = String(rows[0]?.id);
  // Their identity at core is their account id here: the keys the vault made are signed for it.
  await t.store.run(
    "INSERT INTO accounts (id, account_id, provider_id, user_id, created_at, updated_at) VALUES (?, ?, 'sovereign', ?, ?, ?)",
    [crypto.randomUUID(), accountId, accountId, ...[new Date(), new Date()].map(at)],
  );
  tokens.set(accountId, fake.signIn(accountId));
  const app = await vaultOf(t.store).app(accountId, CLIENT_ID);
  const account = (await vaultOf(t.store).read(accountId)).account;
  if (!app || !account) throw new Error('no keys in the vault');
  const identity = JSON.parse(app.identity) as {
    receive: { publicKey: string; privateKey: MyKeys['wrapped']['receive'] };
    sign: { publicKey: string; privateKey: MyKeys['wrapped']['sign'] };
  };
  return {
    accountId,
    appKey: opened.key,
    keys: {
      receivingKey: identity.receive.publicKey,
      signingKey: identity.sign.publicKey,
      signature: app.signature,
      accountSigningKey: account.signingPublic,
      wrapped: { receive: identity.receive.privateKey, sign: identity.sign.privateKey },
    },
  };
}

/** A time as the auth store keeps it. */
const at = (time: Date): Date | number => (t.store.family === 'postgres' ? time : time.getTime());

/** Core knows a person's keys once they have opened Tusk through it. */
const opensTusk = (who: Someone) => fake.setKeys(who.accountId, who.keys);

const op = (value: Record<string, unknown>) => {
  const parsed = parseOp({ opId: crypto.randomUUID(), ...value });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
};

/** A person's open Tusk: the keyrings it holds, and `handOn` over Tusk's own routes and operations, as `ContentKeysProvider` runs it. */
function page(
  who: Someone,
  keysFrom: () => PeopleKeysDeps = deps,
  adjust: (keys: AppKeys) => AppKeys = (keys) => keys,
) {
  const rings = new Map<string, Keyring>();
  const kept = new Map<string, unknown>();
  const keys = adjust(
    appKeys({
      core: fake.url,
      clientId: CLIENT_ID,
      returnTo: `${t.settings.url}/keys/return`,
      backend: {
        get: async (key) => kept.get(key),
        set: async (key, value) => void kept.set(key, value),
        delete: async (key) => void kept.delete(key),
      },
    }),
  );
  const routes: typeof fetch = async (input) => {
    const path = new URL(String(input), t.settings.url).pathname;
    if (path === '/api/keys/content') return getKeyRecords(who.accountId, database);
    if (path === '/api/keys/me') return myKeys(who.accountId, keysFrom());
    const other = /^\/api\/keys\/people\/([^/]+)$/.exec(path)?.[1];
    if (other) return theirKeys(who.accountId, decodeURIComponent(other), keysFrom());
    return new Response(null, { status: 404 });
  };
  const send = async (value: Record<string, unknown>) =>
    (await applyOp(database, who.accountId, op(value), { now: Date.now() })).status === 'applied';
  /** A keyring kept as this person's record (`key.keep`), or a new epoch made with it (`key.rotate`), as `ContentKeysProvider` does. */
  const store = async (
    kind: 'key.keep' | 'key.rotate',
    scope: KeyScope,
    scopeId: string,
    ring: Keyring,
  ) => {
    const record = await wrapKeyring(ring, who.appKey, {
      accountId: who.accountId,
      scope,
      scopeId,
    });
    const done = await send({ op: kind, scope, scopeId, epoch: latestEpoch(ring), record });
    if (done) rings.set(`${scope}:${scopeId}`, ring);
    return done;
  };
  return {
    rings,
    hold: (scope: KeyScope, scopeId: string, ring: Keyring) =>
      rings.set(`${scope}:${scopeId}`, ring),
    pass: () =>
      handOn({
        accountId: who.accountId,
        keys,
        appKey: who.appKey,
        fetch: routes,
        ringOf: (scope, scopeId) => rings.get(`${scope}:${scopeId}`),
        keep: (scope, scopeId, ring) => store('key.keep', scope, scopeId, ring),
        rotate: (scope, scopeId, ring) => store('key.rotate', scope, scopeId, ring),
        send,
      }),
  };
}

/** A sealed workspace, its key held by `owner` alone, and `members` in it. */
async function sealedWorkspace(owner: Someone, members: readonly Someone[]) {
  const { workspace, workspaceMember, contentKey } = tablesOf(database);
  const id = crypto.randomUUID();
  const now = Date.now();
  await dbAll(
    database,
    sql`INSERT INTO ${workspace} (id, name, key_epoch, created_by, created_at, updated_at) VALUES (${id}, 'sealed', 1, ${owner.accountId}, ${now}, ${now}) RETURNING id`,
  );
  for (const [who, role] of [
    [owner, 'owner'] as const,
    ...members.map((m) => [m, 'member'] as const),
  ])
    await dbAll(
      database,
      sql`INSERT INTO ${workspaceMember} (workspace_id, account_id, role, added_by, created_at) VALUES (${id}, ${who.accountId}, ${role}, ${owner.accountId}, ${now}) RETURNING account_id`,
    );
  const ring = newKeyring();
  const record = await wrapKeyring(ring, owner.appKey, {
    accountId: owner.accountId,
    scope: 'workspace',
    scopeId: id,
  });
  await dbAll(
    database,
    sql`INSERT INTO ${contentKey} (scope, scope_id, account_id, epoch, record, created_at, updated_at) VALUES ('workspace', ${id}, ${owner.accountId}, 1, ${record}, ${now}, ${now}) RETURNING account_id`,
  );
  return { id, ring };
}

const same = (a: Keyring | undefined, b: Keyring) =>
  a !== undefined &&
  [...a.keys()].join() === [...b.keys()].join() &&
  [...b.keys()].every((epoch) => a.get(epoch)?.join() === b.get(epoch)?.join());

describe(`keys handed on (${leg})`, () => {
  it('lets someone added in once a holder has Tusk open, and leaves a person who has not opened Tusk waiting until they have', async () => {
    const [ada, grace, linus] = [
      await someone('ada'),
      await someone('grace'),
      await someone('linus'),
    ];
    opensTusk(ada);
    opensTusk(grace);
    const w = await sealedWorkspace(ada, [grace, linus]);
    const [adaPage, gracePage, linusPage] = [page(ada), page(grace), page(linus)];
    adaPage.hold('workspace', w.id, w.ring);

    // Grace has nothing yet, and nothing to give.
    expect(await gracePage.pass()).toEqual({ kept: 0, handed: 0, rotated: 0, changed: [] });
    // Ada's Tusk hands Grace the key; Linus has not opened Tusk, so core has no keys of his, and he waits.
    expect(await adaPage.pass()).toEqual({ kept: 0, handed: 1, rotated: 0, changed: [] });
    expect(
      (await waitingFor(database, ada.accountId, Date.now())).map((each) => each.accountId),
    ).toEqual([linus.accountId]);
    // What the server carries for Grace is no key it can use: not the keyring's bytes, in any form.
    const [grant] = await grantsFor(database, grace.accountId);
    expect(grant?.fromAccountId).toBe(ada.accountId);
    const key = Buffer.from(w.ring.get(1) as Uint8Array);
    for (const form of ['base64url', 'base64', 'hex'] as const)
      expect(Buffer.from(grant?.record ?? '', 'base64url').toString()).not.toContain(
        key.toString(form),
      );

    // Grace's Tusk takes it, as her own record under her own app key, and the grant is used up.
    expect(await gracePage.pass()).toEqual({ kept: 1, handed: 0, rotated: 0, changed: [] });
    expect(same(gracePage.rings.get(`workspace:${w.id}`), w.ring)).toBe(true);
    expect(await grantsFor(database, grace.accountId)).toEqual([]);
    const records = (await (await getKeyRecords(grace.accountId, database)).json()) as {
      records: { scopeId: string; record: string }[];
    };
    const mine = records.records.find((each) => each.scopeId === w.id);
    expect(
      same(
        await unwrapKeyring(mine?.record ?? '', grace.appKey, {
          accountId: grace.accountId,
          scope: 'workspace',
          scopeId: w.id,
        }),
        w.ring,
      ),
    ).toBe(true);

    // Nothing more to hand while Linus has not opened Tusk; once he has, either holder's Tusk lets him in.
    expect(await adaPage.pass()).toEqual({ kept: 0, handed: 0, rotated: 0, changed: [] });
    opensTusk(linus);
    expect(await gracePage.pass()).toEqual({ kept: 0, handed: 1, rotated: 0, changed: [] });
    expect(await adaPage.pass()).toEqual({ kept: 0, handed: 0, rotated: 0, changed: [] });
    expect(await linusPage.pass()).toEqual({ kept: 1, handed: 0, rotated: 0, changed: [] });
    expect(same(linusPage.rings.get(`workspace:${w.id}`), w.ring)).toBe(true);
    expect(await waitingFor(database, ada.accountId, Date.now())).toEqual([]);
  });

  it('makes a new epoch when someone is removed, which reaches those who still read and not them, and keeps every epoch for the others', async () => {
    const [ada, grace, linus] = [
      await someone('ada'),
      await someone('grace'),
      await someone('linus'),
    ];
    for (const who of [ada, grace, linus]) opensTusk(who);
    const w = await sealedWorkspace(ada, [grace, linus]);
    const [adaPage, gracePage, linusPage] = [page(ada), page(grace), page(linus)];
    adaPage.hold('workspace', w.id, w.ring);
    expect(await adaPage.pass()).toEqual({ kept: 0, handed: 2, rotated: 0, changed: [] });
    expect(await gracePage.pass()).toMatchObject({ kept: 1 });
    expect(await linusPage.pass()).toMatchObject({ kept: 1 });

    // Ada removes Linus. Her Tusk makes the next epoch and hands it to Grace, not to Linus, whose record goes.
    expect(
      (
        await applyOp(
          database,
          ada.accountId,
          op({ op: 'member.remove', workspaceId: w.id, accountId: linus.accountId }),
          { now: Date.now() },
        )
      ).status,
    ).toBe('applied');
    expect(await adaPage.pass()).toEqual({ kept: 0, handed: 1, rotated: 1, changed: [] });
    const next = adaPage.rings.get(`workspace:${w.id}`);
    expect([...(next?.keys() ?? [])]).toEqual([1, 2]);
    expect(await gracePage.pass()).toEqual({ kept: 1, handed: 0, rotated: 0, changed: [] });
    expect(same(gracePage.rings.get(`workspace:${w.id}`), next as Keyring)).toBe(true);
    expect(await linusPage.pass()).toEqual({ kept: 0, handed: 0, rotated: 0, changed: [] });
    const linusRecords = (await (await getKeyRecords(linus.accountId, database)).json()) as {
      records: { scopeId: string }[];
    };
    expect(linusRecords.records.some((each) => each.scopeId === w.id)).toBe(false);
    const { contentKey } = tablesOf(database);
    expect(
      await dbAll(
        database,
        sql`SELECT 1 AS one FROM ${contentKey} WHERE scope_id = ${w.id} AND account_id = ${linus.accountId}`,
      ),
    ).toEqual([]);
    // Nothing more to do for anyone.
    expect(await adaPage.pass()).toEqual({ kept: 0, handed: 0, rotated: 0, changed: [] });
  });

  it('works the same standalone, with people’s keys from Tusk’s own vault and no core, and nobody sends a link', async () => {
    const [ada, grace] = [await someone('ada'), await someone('grace')];
    const w = await sealedWorkspace(ada, [grace]);
    const [adaPage, gracePage] = [page(ada, alone), page(grace, alone)];
    adaPage.hold('workspace', w.id, w.ring);
    // What the vault gives of someone else, to someone handing them a key, is their public keys alone: nothing of their private ones, even wrapped.
    const theirs = (await (await theirKeys(ada.accountId, grace.accountId, alone())).json()) as {
      sub: string;
      keys: Record<string, unknown>;
    };
    expect(theirs.sub).toBe(grace.accountId);
    expect(Object.keys(theirs.keys).sort()).toEqual([
      'accountSigningKey',
      'receivingKey',
      'signature',
      'signingKey',
      'sub',
    ]);
    expect((await (await myKeys(grace.accountId, alone())).json()).keys.wrapped).toBeDefined();
    expect(await adaPage.pass()).toEqual({ kept: 0, handed: 1, rotated: 0, changed: [] });
    expect(await gracePage.pass()).toEqual({ kept: 1, handed: 0, rotated: 0, changed: [] });
    expect(same(gracePage.rings.get(`workspace:${w.id}`), w.ring)).toBe(true);
    expect(await waitingFor(database, ada.accountId, Date.now())).toEqual([]);
  });

  it('hands nothing to someone whose keys changed, says who, and hands on once the person trusts the new keys', async () => {
    const [ada, grace] = [await someone('ada'), await someone('grace')];
    opensTusk(ada);
    opensTusk(grace);
    const w = await sealedWorkspace(ada, [grace]);
    // Ada's browser saw other keys for Grace before (sdk §9.4): what the SDK answers then. Detecting it is the SDK's, tested there.
    let trusted = false;
    const adaPage = page(ada, deps, (keys) => ({
      ...keys,
      checkPerson: async (person) =>
        person.sub === grace.accountId && !trusted
          ? { ok: false, reason: 'changed' }
          : keys.checkPerson(person),
    }));
    adaPage.hold('workspace', w.id, w.ring);

    const first = await adaPage.pass();
    expect(first).toMatchObject({ handed: 0, kept: 0, rotated: 0 });
    expect(first.changed.map(({ accountId, name }) => ({ accountId, name }))).toEqual([
      { accountId: grace.accountId, name: 'grace' },
    ]);
    // Nothing waits for Grace from Ada: she is still waiting for the key.
    expect(await grantsFor(database, grace.accountId)).toEqual([]);

    // Ada trusts the new keys, as the notice asks (`ChangedKeys.tsx` calls the SDK's `trustChanged` with them), and the next pass hands the key on.
    expect(first.changed[0]?.keys.sub).toBe(grace.accountId);
    trusted = true;
    expect(await adaPage.pass()).toEqual({ kept: 0, handed: 1, rotated: 0, changed: [] });
  });

  it('gives nobody’s keys to someone they are not handing a key to or being handed one by, and none where no core is set', async () => {
    const [ada, grace, outsider] = [
      await someone('ada'),
      await someone('grace'),
      await someone('outsider'),
    ];
    for (const who of [ada, grace, outsider]) opensTusk(who);
    const w = await sealedWorkspace(ada, [grace]);
    const ask = async (from: Someone, about: Someone) =>
      (await theirKeys(from.accountId, about.accountId, deps())).status;

    // Ada holds the key and Grace waits for it: Ada may have Grace's public keys, to hand it to her; Grace has nothing from Ada yet.
    const graceKeys = await theirKeys(ada.accountId, grace.accountId, deps());
    expect(graceKeys.status).toBe(200);
    expect(await graceKeys.json()).toMatchObject({
      sub: grace.accountId,
      keys: { receivingKey: grace.keys.receivingKey },
    });
    expect(await ask(grace, ada)).toBe(404);
    // Once Ada has handed it on, Grace may have Ada's, to check whose it is.
    const adaPage = page(ada);
    adaPage.hold('workspace', w.id, w.ring);
    expect(await adaPage.pass()).toMatchObject({ handed: 1 });
    expect(await ask(grace, ada)).toBe(200);
    // Someone in nothing with either has no one's keys, and nobody has theirs; nor does anyone have their own as someone else's.
    for (const [from, about] of [
      [outsider, ada],
      [outsider, grace],
      [ada, outsider],
      [grace, outsider],
      [ada, ada],
    ] as const)
      expect(await ask(from, about), `${from.accountId} ${about.accountId}`).toBe(404);
    // A person's own keys are theirs to have; where no core is set there is nothing to ask.
    expect((await myKeys(outsider.accountId, deps())).status).toBe(200);
    const none: PeopleKeysDeps = { ...deps(), source: async () => undefined };
    expect((await myKeys(ada.accountId, none)).status).toBe(404);
    expect((await theirKeys(ada.accountId, grace.accountId, none)).status).toBe(404);
  });
});
