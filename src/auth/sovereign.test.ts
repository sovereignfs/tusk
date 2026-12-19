import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbAll } from '../db/exec';
import { authTable } from '../db/tables';
import { testTarget } from '../db/test-support';
import {
  type FakeSovereign,
  type FakeUser,
  type LoginOverrides,
  startFakeSovereign,
} from './testing/fake-sovereign';
import { type TestAuth, type TestClient, makeAuth } from './test-support';
import { accountOfSub } from '../sovereign/identity';

/**
 * Sign-in through Sovereign (DESIGN.md §6), over real requests: better-auth's own handler on one
 * side, a fake Sovereign (`testing/fake-sovereign.ts`) on the other, and whichever database the
 * leg runs on in between. What is tested is what the sign-in promises: who gets in, as whom, and
 * what a forged or refused login leaves behind.
 */
const { leg } = testTarget();

/** What a test expects to be there, and says so plainly when it is not. */
function got<T>(value: T | null | undefined): T {
  if (value === undefined || value === null)
    throw new Error('expected a value, and there was none');
  return value;
}

let addresses = 0;
const visitor = (t: TestAuth): TestClient =>
  t.client().from(`10.9.${Math.floor(addresses / 250)}.${(addresses++ % 250) + 1}`);

let people = 0;
const person = (extra: Partial<FakeUser> = {}): FakeUser => {
  const n = ++people;
  return {
    sub: `sovereign-user-${n}`,
    email: `person${n}@sovereign.test`,
    name: `Person ${n}`,
    ...extra,
  };
};

interface Login {
  /** Where the callback sent the browser. */
  location: URL;
  status: number;
  signedIn: boolean;
}

/** The whole dance a browser does, without the browser: start, go to Sovereign, come back. */
async function login(
  t: TestAuth,
  fake: FakeSovereign,
  client: TestClient,
  user: FakeUser,
  overrides?: LoginOverrides,
): Promise<Login> {
  fake.signInAs(user, overrides);
  // The package's route (auth.md §8): the SDK's pending sign-in in its cookie, and the browser sent to core.
  const start = await client.get('/api/auth/sign-in/sovereign?returnTo=%2F');
  expect(start.status).toBe(302);
  const authorize = await fetch(got(start.headers.get('location')), { redirect: 'manual' });
  const back = authorize.headers.get('location');
  expect(back).toBeTruthy();
  const callback = await client.follow(back as string);
  const location = new URL(callback.headers.get('location') ?? '/', t.settings.url);
  return { location, status: callback.status, signedIn: client.has('session_token') };
}

/** The auth store's tables, `@sovereignfs/auth`'s since the move (ADR 0001). */
const tables = (t: TestAuth) => ({
  user: authTable(t.database, 'users'),
  account: authTable(t.database, 'accounts'),
  session: authTable(t.database, 'sessions'),
});
const accounts = (t: TestAuth) =>
  dbAll<{
    provider_id: string;
    account_id: string;
    access_token: string | null;
    id_token: string | null;
  }>(
    t.database,
    sql`SELECT provider_id, account_id, access_token, id_token FROM ${tables(t).account}`,
  );
const users = (t: TestAuth) =>
  dbAll<{ id: string; email: string; name: string; email_verified: boolean | number }>(
    t.database,
    sql`SELECT id, email, name, email_verified FROM ${tables(t).user}`,
  );

describe(`Sovereign sign-in, open sign-up (${leg})`, () => {
  let fake: FakeSovereign;
  let t: TestAuth;
  beforeAll(async () => {
    fake = await startFakeSovereign();
    t = await makeAuth({
      local: false,
      signUp: 'open',
      sovereign: { issuer: fake.issuer, clientId: fake.clientId, clientSecret: fake.clientSecret },
    });
  });
  afterAll(async () => {
    await t.close();
    await fake.close();
  });

  it('signs a new person in as the account Sovereign says they are: its sub, email and name', async () => {
    const who = person();
    const result = await login(t, fake, visitor(t), who);
    expect(result.signedIn).toBe(true);
    expect(result.location.pathname).toBe('/');

    const user = (await users(t)).find((u) => u.email === who.email);
    expect(user).toMatchObject({ email: who.email, name: who.name });
    expect(Boolean(user?.email_verified)).toBe(true);
    const account = (await accounts(t)).find((a) => a.account_id === who.sub);
    expect(account).toMatchObject({ provider_id: 'sovereign', account_id: who.sub });
  });

  it('asks Sovereign the way its client was registered: the exact callback, PKCE S256, the client secret by basic auth', async () => {
    const before = fake.authorizations.length;
    await login(t, fake, visitor(t), person());
    const asked = got(fake.authorizations[before]).searchParams;
    expect(asked.get('redirect_uri')).toBe(`${t.settings.url}/api/auth/callback/sovereign`);
    expect(asked.get('client_id')).toBe(fake.clientId);
    expect(asked.get('code_challenge_method')).toBe('S256');
    expect(asked.get('scope')?.split(/[ +]/)).toEqual(
      expect.arrayContaining(['openid', 'profile', 'email']),
    );
    expect(asked.get('nonce')).toBeTruthy();
    const token = got(fake.tokenRequests.at(-1));
    expect(token.authorization).toMatch(/^Basic /);
    expect(token.form.get('code_verifier')).toBeTruthy();
  });

  it('recognises the same person next time by their sub, and does not make another account', async () => {
    const who = person();
    await login(t, fake, visitor(t), who);
    const first = (await users(t)).length;
    const again = await login(t, fake, visitor(t), who);
    expect(again.signedIn).toBe(true);
    expect((await users(t)).length).toBe(first);
  });

  it('signs in by sub even when the email address has changed at Sovereign', async () => {
    const who = person();
    await login(t, fake, visitor(t), who);
    const before = (await users(t)).length;
    const result = await login(t, fake, visitor(t), { ...who, email: `moved-${who.email}` });
    expect(result.signedIn).toBe(true);
    expect((await users(t)).length).toBe(before);
  });

  it('falls back to the part of the email before the @ when Sovereign sends no name', async () => {
    const who = person({ name: undefined as unknown as string });
    delete (who as { name?: string }).name;
    const result = await login(t, fake, visitor(t), who);
    expect(result.signedIn).toBe(true);
    expect((await users(t)).find((u) => u.email === who.email)?.name).toBe(who.email.split('@')[0]);
  });

  it('keeps the refresh token Sovereign handed over sealed, and no other token anywhere', async () => {
    const who = person();
    await login(t, fake, visitor(t), who);
    const stored = await accounts(t);
    expect(stored.length).toBeGreaterThan(0);
    // Core's access and ID tokens are the SDK's for one request: better-auth's row holds none.
    for (const row of stored) expect([row.access_token, row.id_token]).toEqual([null, null]);
    // The refresh token is kept, for the calls Tusk makes to core for this person (`src/auth/sdk-stores.ts`), and only sealed.
    const { rows } = await t.store.run('SELECT sealed, fingerprint FROM sv_tokens WHERE sub = ?', [
      who.sub,
    ]);
    expect(rows).toHaveLength(1);
    const sealed = String(rows[0]?.sealed);
    expect(sealed).not.toContain('rt_');
    expect(sealed.length).toBeGreaterThan(40);
    expect(String(rows[0]?.fingerprint)).toMatch(/^[0-9a-f]{64}$/);
  });

  // `@sovereignfs/sdk` before 2.11.1 did not check this signature (openid-client checks it only when asked); this test was an expected
  // failure until Tusk took the release that does.
  it('refuses an ID token signed by a key Sovereign does not publish, and leaves no account', async () => {
    const who = person();
    const before = (await users(t)).length;
    const result = await login(t, fake, visitor(t), who, { signWithWrongKey: true });
    expect(result.signedIn).toBe(false);
    expect(result.location.searchParams.get('error')).toBeTruthy();
    expect((await users(t)).length).toBe(before);
    expect((await users(t)).some((u) => u.email === who.email)).toBe(false);
  });

  it('refuses an ID token meant for another client', async () => {
    const result = await login(t, fake, visitor(t), person(), { claims: { aud: 'someone-else' } });
    expect(result.signedIn).toBe(false);
    expect(result.location.searchParams.get('error')).toBeTruthy();
  });

  it('refuses an ID token that does not carry the nonce it was asked to', async () => {
    const result = await login(t, fake, visitor(t), person(), { omitNonce: true });
    expect(result.signedIn).toBe(false);
    expect(result.location.searchParams.get('error')).toBeTruthy();
  });

  it('brings the person back to the sign-in page with a reason when they decline', async () => {
    const client = visitor(t);
    fake.denyNext();
    const start = await client.get('/api/auth/sign-in/sovereign?returnTo=%2F');
    const authorize = await fetch(got(start.headers.get('location')), { redirect: 'manual' });
    const callback = await client.follow(authorize.headers.get('location') as string);
    const location = new URL(callback.headers.get('location') ?? '', t.settings.url);
    expect(location.pathname).toBe('/sign-in');
    // The package's one word for a sign-in through core that did not work (auth.md §8), which the page says in words.
    expect(location.searchParams.get('error')).toBe('sovereign');
    expect(client.has('session_token')).toBe(false);
  });

  it('does not accept a callback twice', async () => {
    const client = visitor(t);
    fake.signInAs(person());
    const start = await client.get('/api/auth/sign-in/sovereign?returnTo=%2F');
    const authorize = await fetch(got(start.headers.get('location')), { redirect: 'manual' });
    const back = authorize.headers.get('location') as string;
    await client.follow(back);
    const replay = visitor(t);
    const second = await replay.follow(back);
    expect(replay.has('session_token')).toBe(false);
    expect(
      new URL(second.headers.get('location') ?? '', t.settings.url).searchParams.get('error'),
    ).toBeTruthy();
  });

  it('ends the session on sign-out without sending the person to Sovereign to sign out there', async () => {
    const client = visitor(t);
    await login(t, fake, client, person());
    const out = await client.post('/api/auth/sign-out', {});
    expect(out.status).toBe(200);
    expect(JSON.stringify(out.body ?? {})).not.toContain(fake.issuer);
    expect(client.has('session_token')).toBe(false);
  });

  it('has no email and password, passkeys or two-factor: none of their routes is there', async () => {
    const before = (await users(t)).length;
    const client = visitor(t);
    for (const path of ['/api/auth/sign-in/email', '/api/auth/sign-up/email']) {
      const reply = await client.post(path, {
        name: 'Mallory',
        email: 'mallory@example.com',
        password: 'correct horse battery',
      });
      expect(reply.status, path).toBe(404);
    }
    for (const path of [
      '/api/auth/two-factor/enable',
      '/api/auth/passkey/generate-register-options',
    ]) {
      expect((await client.post(path, { password: 'x' })).status, path).toBe(404);
    }
    expect(client.has('session_token')).toBe(false);
    expect((await users(t)).length).toBe(before);
  });
});

describe(`Sovereign sign-in, first account only (${leg})`, () => {
  let fake: FakeSovereign;
  let t: TestAuth;
  beforeAll(async () => {
    fake = await startFakeSovereign();
    t = await makeAuth({
      local: false,
      signUp: 'closed',
      sovereign: { issuer: fake.issuer, clientId: fake.clientId, clientSecret: fake.clientSecret },
    });
  });
  afterAll(async () => {
    await t.close();
    await fake.close();
  });

  // `TUSK_AUTH_SIGNUP` is for Tusk's own accounts: who may sign in through core is core's to say (auth.md §5).
  it('lets everyone core signs in through, whatever the sign-up setting', async () => {
    const first = await login(t, fake, visitor(t), person());
    expect(first.signedIn).toBe(true);
    const second = person();
    const also = await login(t, fake, visitor(t), second);
    expect(also.signedIn).toBe(true);
    expect((await users(t)).some((u) => u.email === second.email)).toBe(true);
  });

  it('still lets the first person back in', async () => {
    const [existing] = await users(t);
    const sub = got((await accounts(t))[0]).account_id;
    const again = await login(t, fake, visitor(t), {
      sub,
      email: got(existing).email,
      name: got(existing).name,
    });
    expect(again.signedIn).toBe(true);
  });
});

/**
 * An account of Tusk's own, made while the instance was standalone, as it is in the store after a core is set (RFC 0001 §1): written through
 * better-auth's adapter, since suite mode has no sign-up of its own to make one with.
 */
async function ownAccount(t: TestAuth, email: string): Promise<string> {
  const context = await t.auth.$context;
  const user = await context.internalAdapter.createUser(
    {
      name: 'Local Ada',
      email,
      emailVerified: true,
    },
    { method: 'email-password' },
  );
  await context.internalAdapter.linkAccount({
    userId: user.id,
    providerId: 'credential',
    accountId: user.id,
    password: 'a hash made while the instance was standalone',
  });
  return user.id;
}

describe(`an instance that moved from standalone to suite mode (${leg})`, () => {
  let fake: FakeSovereign;
  let t: TestAuth;
  beforeAll(async () => {
    fake = await startFakeSovereign();
    t = await makeAuth({
      signUp: 'open',
      sovereign: { issuer: fake.issuer, clientId: fake.clientId, clientSecret: fake.clientSecret },
    });
  });
  afterAll(async () => {
    await t.close();
    await fake.close();
  });

  it('does not attach a Sovereign login to an account of Tusk’s own because the email address is the same', async () => {
    // A confirmed address is the strongest case for matching by email, and the package still never does (auth.md §9).
    const email = 'shared@example.com';
    await ownAccount(t, email);
    const before = (await users(t)).length;

    const result = await login(t, fake, visitor(t), person({ email }));
    expect(result.signedIn).toBe(false);
    expect(result.location.searchParams.get('error')).toBe('account_not_linked');
    expect((await users(t)).length).toBe(before);
    expect((await accounts(t)).some((a) => a.provider_id === 'sovereign')).toBe(false);
  });

  it('has no password sign-in for those accounts, and no way to link one to core', async () => {
    const email = 'own-before@example.com';
    await ownAccount(t, email);
    const password = await visitor(t).post('/api/auth/sign-in/email', { email, password: 'x' });
    expect(password.status).toBe(404);
    for (const path of ['/api/auth/sv/link-sovereign', '/api/auth/link-social']) {
      const reply = await visitor(t).post(path, { password: 'x', provider: 'sovereign' });
      expect(reply.status, path).toBe(404);
    }
  });

  it('lets a Sovereign login with a different email make its own account', async () => {
    const result = await login(t, fake, visitor(t), person());
    expect(result.signedIn).toBe(true);
  });
});

describe(`Sovereign sign-in against a provider that cannot be checked (${leg})`, () => {
  it('does not offer sign-in at all when discovery publishes no signing keys, rather than trusting unverified tokens', async () => {
    const fake = await startFakeSovereign({ omitFromDiscovery: ['jwks_uri'] });
    const t = await makeAuth({
      local: false,
      signUp: 'open',
      sovereign: { issuer: fake.issuer, clientId: fake.clientId, clientSecret: fake.clientSecret },
    });
    try {
      const reply = await visitor(t).post('/api/auth/sign-in/social', {
        provider: 'sovereign',
        callbackURL: '/',
      });
      expect(reply.status).toBeGreaterThanOrEqual(400);
      expect(reply.body?.url).toBeUndefined();
      expect(fake.authorizations).toHaveLength(0);
    } finally {
      await t.close();
      await fake.close();
    }
  });
});

describe(`Sovereign sign-in when only local is on (${leg})`, () => {
  let t: TestAuth;
  beforeAll(async () => {
    t = await makeAuth({ signUp: 'open' });
  });
  afterAll(async () => t.close());

  it('has no Sovereign sign-in to start', async () => {
    const reply = await visitor(t).post('/api/auth/sign-in/social', {
      provider: 'sovereign',
      callbackURL: '/',
    });
    expect(reply.status).toBeGreaterThanOrEqual(400);
    expect(reply.body?.url).toBeUndefined();
  });
});

describe(`Sovereign sign-in when core cannot be reached (${leg})`, () => {
  let t: TestAuth;
  beforeAll(async () => {
    // Nothing listens here: the instance is up, and its core is not.
    t = await makeAuth({
      signUp: 'open',
      sovereign: { issuer: 'http://localhost:1', clientId: 'x', clientSecret: 'y' },
    });
  });
  afterAll(async () => t.close());

  it('starts anyway, and answers a Sovereign sign-in with a refusal and not a crash', async () => {
    const client = visitor(t);
    const start = await client.post('/api/auth/sign-in/social', {
      provider: 'sovereign',
      callbackURL: '/',
    });
    expect(start.status).toBeGreaterThanOrEqual(400);
    expect(start.body?.url).toBeUndefined();
    expect(client.has('session_token')).toBe(false);
  });
});

describe(`what Sovereign's notices find here (${leg})`, () => {
  let fake: FakeSovereign;
  let t: TestAuth;
  beforeAll(async () => {
    fake = await startFakeSovereign();
    t = await makeAuth({
      signUp: 'open',
      sovereign: { issuer: fake.issuer, clientId: fake.clientId, clientSecret: fake.clientSecret },
    });
  });
  afterAll(async () => {
    await t.close();
    await fake.close();
  });

  // Ending the sessions a notice names is the package's (`coreNotices`, src/sovereign/notices.test.ts); this is Tusk's lookup of the account.
  it('finds the account by the sub, the same one at every sign-in', async () => {
    const ada = person();
    await login(t, fake, visitor(t), ada);
    const account = got(await accountOfSub(t.store, ada.sub));
    expect(await accountOfSub(t.store, 'nobody-knows-this-sub')).toBeNull();
    expect(await login(t, fake, visitor(t), ada)).toMatchObject({ signedIn: true });
    expect(await accountOfSub(t.store, ada.sub)).toBe(account);
  });

  it('does not find an account of Tusk’s own by a sub it has not linked', async () => {
    const email = 'local-notice@example.com';
    const id = await ownAccount(t, email);
    expect(await accountOfSub(t.store, email)).toBeNull();
    expect(await accountOfSub(t.store, id)).toBeNull();
  });
});
