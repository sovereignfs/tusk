import { expect, test, type Page } from '@playwright/test';
import { signOut } from './helpers';
import { PORTS } from './ports';

/**
 * Suite mode (RFC 0001 §1, DESIGN.md §6): signing in through Sovereign, a fake one (`e2e/fake-sovereign-server.ts`), on two instances of their own: one
 * set up with a core and only its first account, and one set up with a core and Tusk's own accounts too, which suite mode wins (their ports are in
 * `e2e/ports.ts`). The instances keep their accounts between the two browsers, so each test is the same whichever runs first: the same person signs in
 * as the same account, and a stranger is turned away either way.
 */
const SOVEREIGN = `http://localhost:${PORTS.sovereign}`;
const BOTH = `http://localhost:${PORTS.both}`;
const FIRST = { sub: 'e2e-first', email: 'first@sovereign.test', name: 'Grace Hopper' };
const SECOND = { sub: 'e2e-second', email: 'second@sovereign.test', name: 'Alan Turing' };

async function nextPersonIs(page: Page, who: { sub: string; email: string; name?: string }) {
  const reply = await page.request.post(`http://localhost:${PORTS.coreControl}/sign-in-as`, {
    data: who,
  });
  expect(reply.ok()).toBe(true);
}

/**
 * Signs in at Sovereign: in suite mode, opening `/sign-in` is all it takes, since the page sends the browser to core and core sends it back. Sign-in is
 * rate-limited, three tries in ten seconds from one address, and both browsers reach these instances from the same one: when told so, wait it out and
 * go again, as a person would.
 */
async function throughSovereign(page: Page, path = '/sign-in') {
  // A limited start of the sign-in through core is the package's route answering itself, a page of its own (auth.md §8).
  const limited = page.getByText(/Too many (tries|attempts|requests)/);
  for (let attempt = 0; attempt < 3; attempt++) {
    // With a cookie whose session has ended the page is sent, and it moves the browser on to core itself, which WebKit reports as an interrupted
    // navigation: that is the page working, and what follows is waited for below.
    await page.goto(path).catch((error: Error) => {
      if (!/interrupted by another navigation/.test(error.message)) throw error;
    });
    await expect(
      limited
        .or(page.getByRole('button', { name: 'User menu' }))
        .or(page.getByText(/already an account/)),
    ).toBeVisible();
    if (!(await limited.isVisible())) return;
    await page.waitForTimeout(10_500);
  }
}

/** Where a page sends the browser, read without following it. */
async function sentTo(page: Page, path: string): Promise<string | null> {
  const reply = await page.request.get(path, { maxRedirects: 0 });
  if (reply.status() < 300 || reply.status() >= 400) return null;
  // The proxy writes the whole address; what is compared is the path and query on Tusk.
  const location = new URL(reply.headers()['location'] ?? '', reply.url());
  return `${location.pathname}${location.search}`;
}

test.describe('an instance in suite mode', () => {
  test.use({ baseURL: SOVEREIGN, viewport: { width: 1280, height: 800 } });
  test.describe.configure({ mode: 'serial', timeout: 90_000 });

  test('sends /sign-in and /sign-up straight to Sovereign, and has none of the pages of Tusk’s own accounts', async ({
    page,
  }) => {
    expect(await sentTo(page, '/sign-in')).toBe('/api/auth/sign-in/sovereign?returnTo=%2F');
    expect(await sentTo(page, '/sign-in?returnTo=%2Finbox')).toBe(
      '/api/auth/sign-in/sovereign?returnTo=%2Finbox',
    );
    // Making an account is core's sign-up (`prompt=create`).
    expect(await sentTo(page, '/sign-up')).toBe(
      '/api/auth/sign-in/sovereign?prompt=create&returnTo=%2F',
    );
    for (const path of ['/forgot-password', '/reset-password']) {
      expect((await page.goto(path))?.status(), path).toBe(404);
    }
  });

  test('the first person signs in as who Sovereign says they are, and signing out is local', async ({
    page,
  }) => {
    await nextPersonIs(page, FIRST);
    await throughSovereign(page);
    await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible();
    await page.getByRole('button', { name: 'User menu' }).click();
    await expect(page.getByText(FIRST.name)).toBeVisible();
    await expect(page.getByText(FIRST.email)).toBeVisible();
    await page.keyboard.press('Escape');

    // Signing out ends this session, and not Sovereign's: the next sign-in does not ask for anything again here, and is the same account.
    await signOut(page);
    await throughSovereign(page);
    await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible();
    await signOut(page);
  });

  // `TUSK_AUTH_SIGNUP` is for Tusk's own accounts: who may sign in through core is core's to say (auth.md §5).
  test('a second person core signs in gets an account of their own, whatever the sign-up setting', async ({
    page,
  }) => {
    await nextPersonIs(page, SECOND);
    await throughSovereign(page);
    await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible();
    await signOut(page);
  });

  // A sign-in through core that did not complete, declined at Sovereign included, comes back with the package's one word for it (auth.md §8).
  test('a person whose sign-in at Sovereign did not complete is told so, once, and is not sent back by itself', async ({
    page,
  }) => {
    await page.goto('/sign-in?error=sovereign');
    await expect(page).toHaveURL(/\/sign-in\?error=sovereign/);
    await expect(page.getByText(/did not complete/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Try again' })).toHaveAttribute(
      'href',
      '/api/auth/sign-in/sovereign?returnTo=%2F',
    );
    await expect(page.getByRole('button', { name: 'User menu' })).toHaveCount(0);
  });

  test('an account that came in through Sovereign has no password, authenticator app or passkeys to manage here', async ({
    page,
  }) => {
    await nextPersonIs(page, FIRST);
    await throughSovereign(page);
    await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible();

    await page.goto('/account?section=security');
    await expect(page.getByRole('heading', { name: 'You sign in with Sovereign' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Change password' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Set up an authenticator app' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add a passkey' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Link Sovereign|Unlink Sovereign/ })).toHaveCount(
      0,
    );
    await signOut(page);
  });

  // What Sovereign tells the app when a person's session there ends, or they delete their account (task 2.9). The fake signs the notice with the key it
  // publishes, as Sovereign does, and the test posts it where the manifest says to.
  type Wrong = 'signature' | 'audience' | 'expired' | 'type';
  async function noticeFrom(
    page: Page,
    kind: 'logout' | 'account-deleted',
    sub: string,
    wrong?: Wrong,
  ): Promise<string> {
    const reply = await page.request.post(`http://localhost:${PORTS.coreControl}/notice`, {
      data: { kind, sub, wrong },
    });
    expect(reply.ok()).toBe(true);
    return reply.text();
  }
  const sendLogout = (page: Page, token: string) =>
    page.request.post('/api/sovereign/backchannel-logout', { form: { logout_token: token } });
  const sendDeletion = (page: Page, token: string) =>
    page.request.post('/api/sovereign/account-deleted', { form: { account_deleted_token: token } });
  async function signInAs(page: Page, who: { sub: string; email: string; name?: string }) {
    await nextPersonIs(page, who);
    await throughSovereign(page);
    await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible();
  }

  test('signing out at Sovereign signs the person out here, wherever they are signed in', async ({
    page,
    browser,
  }) => {
    await signInAs(page, FIRST);
    const other = await browser.newContext({ baseURL: SOVEREIGN });
    const elsewhere = await other.newPage();
    await signInAs(elsewhere, FIRST);

    const reply = await sendLogout(page, await noticeFrom(page, 'logout', FIRST.sub));
    expect(reply.status()).toBe(200);
    for (const tab of [page, elsewhere]) {
      await tab.goto('/desk');
      await expect(tab).toHaveURL(/\/sign-in/);
    }
    await other.close();
    // And they can sign in again: the account is theirs still.
    await signInAs(page, FIRST);
    await signOut(page);
  });

  test('a notice that is wrong, or is sent twice, is refused and ends nothing', async ({
    page,
  }) => {
    await signInAs(page, FIRST);
    for (const wrong of ['signature', 'audience', 'expired', 'type'] as const) {
      const reply = await sendLogout(page, await noticeFrom(page, 'logout', FIRST.sub, wrong));
      // Refused with nothing said (auth.md §8): what was wrong with it is not the sender's to learn.
      expect(reply.status(), wrong).toBe(400);
    }
    // A deletion token is not a logout token, nor the reverse.
    expect(
      (await sendLogout(page, await noticeFrom(page, 'account-deleted', FIRST.sub))).status(),
    ).toBe(400);
    expect((await sendDeletion(page, await noticeFrom(page, 'logout', FIRST.sub))).status()).toBe(
      400,
    );
    // Nothing at all, and not a form.
    expect(
      (await page.request.post('/api/sovereign/backchannel-logout', { form: {} })).status(),
    ).toBe(400);
    expect(
      (
        await page.request.post('/api/sovereign/account-deleted', {
          data: { account_deleted_token: 'x.y.z' },
        })
      ).status(),
    ).toBe(400);
    // They are still signed in.
    await page.goto('/desk');
    await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible();

    // The same good notice twice: the first ends the session, the second is a replay.
    const token = await noticeFrom(page, 'logout', FIRST.sub);
    expect((await sendLogout(page, token)).status()).toBe(200);
    expect((await sendLogout(page, token)).status()).toBe(400);
  });

  test('these addresses answer only a POST, and no one who asks for them is shown anything', async ({
    page,
  }) => {
    for (const path of ['/api/sovereign/backchannel-logout', '/api/sovereign/account-deleted']) {
      expect((await page.request.get(path)).status(), path).toBe(405);
    }
  });

  test('a person who deletes their account at Sovereign is deleted here, and the first-account rule is open again', async ({
    page,
  }) => {
    await signInAs(page, FIRST);
    const reply = await sendDeletion(page, await noticeFrom(page, 'account-deleted', FIRST.sub));
    expect(reply.status()).toBe(200);
    await page.goto('/desk');
    await expect(page).toHaveURL(/\/sign-in/);

    // Said again (a retry that was not needed), it is a notice about a person nobody here knows, and is answered 200.
    expect(
      (await sendDeletion(page, await noticeFrom(page, 'account-deleted', FIRST.sub))).status(),
    ).toBe(200);
    // The instance has no one in it now, so the next person to come is its first (the same person, as the tests that follow expect their account).
    await signInAs(page, FIRST);
    await signOut(page);
  });

  test('deleting the account asks for no password, deletes it, and leaves the instance open to its first person again', async ({
    page,
  }) => {
    await nextPersonIs(page, FIRST);
    await throughSovereign(page);
    await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible();

    await page.goto('/account?section=data');
    await page.getByRole('button', { name: 'Delete my account…' }).click();
    await expect(page.getByLabel('Your password')).toHaveCount(0);
    await page.getByRole('button', { name: 'Delete my account for good' }).click();
    // The front page for a visitor: the session's cookie went with the account, so nothing takes this browser for signed in, and nothing sends it
    // back to core by itself (where, still signed in, it would get a new account at once).
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'User menu' })).toHaveCount(0);
    expect(
      (await page.context().cookies()).some((c) => c.name.endsWith('session_token') && c.value),
    ).toBe(false);

    // The instance has no one in it now, so the next person to come is its first, and is let in (the same person: the tests that follow, and the other
    // browser's run of these, expect the instance to have their account).
    await nextPersonIs(page, FIRST);
    await throughSovereign(page);
    await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible();
    await signOut(page);
  });
});

test.describe('an instance set up with a core and Tusk’s own accounts too', () => {
  test.use({ baseURL: BOTH, viewport: { width: 1280, height: 800 } });
  test.describe.configure({ mode: 'serial', timeout: 90_000 });

  test('is in suite mode: nothing of Tusk’s own accounts is there, and core signs people in', async ({
    page,
  }) => {
    expect(await sentTo(page, '/sign-in')).toBe('/api/auth/sign-in/sovereign?returnTo=%2F');
    expect(await sentTo(page, '/sign-up')).toBe(
      '/api/auth/sign-in/sovereign?prompt=create&returnTo=%2F',
    );
    for (const path of ['/forgot-password', '/reset-password']) {
      expect((await page.goto(path))?.status(), path).toBe(404);
    }
    const password = await page.request.post('/api/auth/sign-in/email', {
      data: { email: 'anyone@example.com', password: 'correct horse battery' },
      headers: { origin: BOTH },
    });
    expect(password.status()).toBe(404);

    await nextPersonIs(page, {
      sub: 'e2e-both-1',
      email: 'both-one@sovereign.test',
      name: 'Katherine Johnson',
    });
    await throughSovereign(page);
    await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible();
    await signOut(page);
  });
});
