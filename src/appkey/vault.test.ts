import { vaultRoute } from '@sovereignfs/sdk/vault';
import { localVault } from '@sovereignfs/sdk/local-vault';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testTarget } from '../db/test-support';
import { type TestAuth, type TestClient, makeAuth } from '../auth/test-support';
import { KEY_SECRET_PATH } from './paths';
import { vaultOf } from './server/vault';

/**
 * **The app key, standalone** (RFC 0001 §3.1), over real requests: the SDK's `localVault` in a browser of its own (a map for IndexedDB), talking to
 * better-auth's handler for the session's secret and to the SDK's `vaultRoute` on Tusk's vault in the auth store, as `/api/keys/vault` does. What is
 * tested is what the person is promised: the password they sign in with makes their keys and opens the same key on another device; a wrong one, or a
 * browser whose session has ended, opens nothing; a new password keeps them; after a reset only the kit opens them; and another person's session
 * reaches none of them.
 */
const { leg } = testTarget();
const PASSWORD = 'correct horse battery';
const NEW_PASSWORD = 'a different long password';

let t: TestAuth;
let vaultId: string;
beforeAll(async () => {
  t = await makeAuth({ signUp: 'open' });
  vaultId = await vaultOf(t.store).vaultId();
});
afterAll(async () => t.close());

let addresses = 0;

/** A browser: its own cookies (a `TestClient`), its own key store, and a `fetch` that reaches the two places the vault asks. */
function browser(client: TestClient = t.client().from(`10.8.0.${++addresses}`)) {
  const kept = new Map<string, unknown>();
  const origin = t.settings.url;
  const fetcher: typeof fetch = async (input, init) => {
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
    if (url.pathname === '/api/keys/vault') {
      // As `accountRoute` does: the account is the session's, never the request's.
      const session = await t.auth.api.getSession({ headers: request.headers });
      if (!session) return new Response(null, { status: 401 });
      return vaultRoute(vaultOf(t.store), { origin })(request, session.user.id);
    }
    return new Response(null, { status: 404 });
  };
  const vault = localVault({
    clientId: 'tusk',
    vaultId,
    path: '/api/keys/vault',
    secretPath: KEY_SECRET_PATH,
    fetch: fetcher,
    backend: {
      get: async (key) => kept.get(key),
      set: async (key, value) => void kept.set(key, value),
      delete: async (key) => void kept.delete(key),
    },
  });
  return { client, vault, fetcher };
}

/** Makes an account as the sign-up form does: the sign-in value derived in the page, sent where the password was. */
async function signUp(email: string) {
  const b = browser();
  const derived = await b.vault.derive(PASSWORD, email);
  const made = await b.client.postRaw('/api/auth/sign-up/email', {
    name: 'Ada',
    email,
    password: derived.signIn,
  });
  expect(made.status).toBe(200);
  return { ...b, secret: derived.secret };
}

/** Signs in as the sign-in form does, in a browser of its own. */
async function signIn(email: string, password = PASSWORD) {
  const b = browser();
  const derived = await b.vault.derive(password, email);
  const reply = await b.client.postRaw('/api/auth/sign-in/email', {
    email,
    password: derived.signIn,
  });
  return { ...b, secret: derived.secret, status: reply.status };
}

/** Whether two app keys are the same key: what one encrypts, the other opens. */
async function same(a: CryptoKey, b: CryptoKey): Promise<boolean> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, a, new Uint8Array([1, 2, 3]));
  try {
    const opened = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, b, sealed);
    return new Uint8Array(opened).join() === '1,2,3';
  } catch {
    return false;
  }
}

async function keyOf(vault: ReturnType<typeof localVault>): Promise<CryptoKey> {
  const opened = await vault.open();
  if (opened.state !== 'open') throw new Error('the key did not open');
  return opened.key;
}

describe(`the app key in Tusk's vault (${leg})`, () => {
  it('is made from the password at sign-up, asks for the kit once, and opens the same key on another device', async () => {
    const first = await signUp('keys-ada@example.com');
    expect(await first.vault.afterSignIn(first.secret)).toBe('set-up');
    const key = await keyOf(first.vault);
    expect(await first.vault.kitPending()).toBe(true);
    expect(await first.vault.keepKit(crypto.getRandomValues(new Uint8Array(32)))).toBe(true);
    expect(await first.vault.kitPending()).toBe(false);

    const second = await signIn('keys-ada@example.com');
    expect(second.status).toBe(200);
    // Locked until the password has opened it in this browser.
    expect((await second.vault.open()).state).toBe('locked');
    expect(await second.vault.afterSignIn(second.secret)).toBe('unlocked');
    expect(await same(key, await keyOf(second.vault))).toBe(true);
  });

  it('opens nothing with another password’s secret, nor once the session has ended', async () => {
    const ada = await signUp('keys-wrong@example.com');
    await ada.vault.afterSignIn(ada.secret);
    const other = await ada.vault.derive('not the password at all', 'keys-wrong@example.com');
    const elsewhere = await signIn('keys-wrong@example.com');
    expect(await elsewhere.vault.afterSignIn(other.secret)).toBe('locked');

    // The key this browser keeps is wrapped by the session's secret, which goes with the session.
    expect((await ada.client.post('/api/auth/sign-out', {})).status).toBe(200);
    expect((await ada.vault.open()).state).toBe('locked');
  });

  it('keeps the keys across a password change, which wraps them for the new password before the old goes', async () => {
    const ada = await signUp('keys-change@example.com');
    await ada.vault.afterSignIn(ada.secret);
    const key = await keyOf(ada.vault);
    const next = await ada.vault.derive(NEW_PASSWORD, 'keys-change@example.com');
    const prepared = await ada.vault.prepareChange(ada.secret, next.secret);
    const changed = await ada.client.postRaw('/api/auth/change-password', {
      currentPassword: (await ada.vault.derive(PASSWORD, 'keys-change@example.com')).signIn,
      newPassword: next.signIn,
    });
    expect(changed.status).toBe(200);
    if (prepared) await ada.vault.finishChange(prepared, true);

    const later = await signIn('keys-change@example.com', NEW_PASSWORD);
    expect(later.status).toBe(200);
    expect(await later.vault.afterSignIn(later.secret)).toBe('unlocked');
    expect(await same(key, await keyOf(later.vault))).toBe(true);
  });

  it('after a password set without the old one (a reset), opens with the kit once, and with the new password after', async () => {
    const email = 'keys-reset@example.com';
    const ada = await signUp(email);
    await ada.vault.afterSignIn(ada.secret);
    const key = await keyOf(ada.vault);
    const kit = crypto.getRandomValues(new Uint8Array(32));
    expect(await ada.vault.keepKit(kit)).toBe(true);
    const { formatKit } = await import('@sovereignfs/sdk/keys');

    // A reset, as the server makes one: the password is replaced, and nothing of the vault is told.
    const reset = await signIn(email);
    const next = await reset.vault.derive(NEW_PASSWORD, email);
    const context = await t.auth.$context;
    const session = await t.auth.api.getSession({
      headers: new Headers({ cookie: reset.client.cookieHeader() }),
    });
    if (!session) throw new Error('expected a session');
    await context.internalAdapter.updatePassword(
      session.user.id,
      await context.password.hash(next.signIn),
    );

    const after = await signIn(email, NEW_PASSWORD);
    expect(after.status).toBe(200);
    expect(await after.vault.afterSignIn(after.secret)).toBe('locked');
    expect(await after.vault.unlockWithKit('not-a-kit', after.secret)).toBe('mistyped');
    expect(await after.vault.unlockWithKit(await formatKit(kit), after.secret)).toBe('unlocked');
    expect(await same(key, await keyOf(after.vault))).toBe(true);

    const again = await signIn(email, NEW_PASSWORD);
    expect(await again.vault.afterSignIn(again.secret)).toBe('unlocked');
  });

  it('gives a person only their own keys: another session reads none of them, and a request with none is refused', async () => {
    const ada = await signUp('keys-mine@example.com');
    await ada.vault.afterSignIn(ada.secret);
    const grace = await signUp('keys-grace@example.com');
    const read = async (b: { fetcher: typeof fetch }) =>
      (
        (await (await b.fetcher('/api/keys/vault')).json()) as {
          value: { sub: string; account?: unknown };
        }
      ).value;
    const adas = await read(ada);
    expect(adas.account).toBeDefined();
    // The account is the session's: Grace's session reads Grace's record, which is empty until she sets hers up, whatever Ada has.
    const graces = await read(grace);
    expect(graces.sub).not.toBe(adas.sub);
    expect(graces.account).toBeUndefined();
    expect((await browser().fetcher('/api/keys/vault')).status).toBe(401);
    expect((await browser().vault.open()).state).toBe('locked');
  });
});
