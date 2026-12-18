import { expect, test } from '@playwright/test';
import { PROTOCOL_VERSION } from '../src/sync/format';
import { EMAIL, PASSWORD, ensureAccount, signInWithoutKeys, signOut, trySignIn } from './helpers';
import { PORTS } from './ports';

/**
 * The Desk on the person's Tusk key (task 20.3, RFC 0001 §3.2), on the second instance (`playwright.config.ts`), whose account is its own. **Every Desk is
 * sealed from its first sign-in:** the server never holds a card of it in the clear. On a page that has not opened the key (a session made without the
 * password), the Desk shows nothing of itself while boards and the Inbox are as they were, and opens once Tusk is unlocked; the Desk key is then kept on the
 * device, in both browsers, until sign-out, which forgets it and what the service worker was given.
 */
test.use({ baseURL: `http://localhost:${PORTS.keys}`, viewport: { width: 1280, height: 800 } });

const origin = `http://localhost:${PORTS.keys}`;

test('a Desk is sealed under the Tusk key from the first sign-in, and works as it did', async ({
  page,
  browserName,
}) => {
  await ensureAccount(page);
  await trySignIn(page, EMAIL, PASSWORD);
  await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible();
  await page.goto('/desk');
  await expect(
    page.getByRole('navigation', { name: 'Lists' }).getByRole('link').first(),
  ).toBeVisible({ timeout: 15_000 });
  // One account for both browsers: each writes a card of its own name.
  const secret = `Secret plan (${browserName})`;
  await page.getByLabel('Add a card').fill(secret);
  await page.getByLabel('Add a card').press('Enter');
  await expect(page.getByRole('link', { name: secret, exact: true })).toBeVisible();

  // On the server: the card, and the first list, are there, and nothing of them in the clear.
  const serverView = async () => {
    const reply = await page.request.post('/api/sync', {
      headers: { origin },
      data: { protocol: PROTOCOL_VERSION, cursor: 0, mutations: [] },
    });
    const text = await reply.text();
    const rows = (JSON.parse(text) as { pull: { rows: unknown[] } }).pull.rows.length;
    return text.includes('Secret plan') || text.includes('Backlog')
      ? 'in the clear'
      : rows >= 2
        ? 'sealed'
        : 'not yet';
  };
  await expect.poll(serverView, { timeout: 30_000 }).toBe('sealed');
  expect(await (await page.request.get('/api/encryption')).json()).toEqual({
    mode: 'personal',
    deskKey: expect.any(String),
  });
  await page.goto('/account?section=data');
  await expect(page.getByText('sealed with your Tusk key, and opens on this device')).toBeVisible();
  await page.goto('/');
  await signOut(page);
});

test('a page that has not opened the key shows nothing of the Desk, opens it once Tusk is unlocked, and keeps it until sign-out', async ({
  page,
  browserName,
}) => {
  await ensureAccount(page);
  await trySignIn(page, EMAIL, PASSWORD);
  await page.goto('/desk');
  await expect(
    page.getByRole('navigation', { name: 'Lists' }).getByRole('link').first(),
  ).toBeVisible({ timeout: 15_000 });
  const mine = `Kept from the server (${browserName})`;
  await page.getByLabel('Add a card').fill(mine);
  await page.getByLabel('Add a card').press('Enter');
  await expect(page.getByRole('link', { name: mine, exact: true })).toBeVisible();
  await signOut(page);
  // Signing out forgot the Desk key on this device.
  const deskKeys = () =>
    page.evaluate(async () => {
      if (!(await indexedDB.databases()).some((each) => each.name === 'tusk-vault')) return -1;
      const db: IDBDatabase = await new Promise((resolve, reject) => {
        const request = indexedDB.open('tusk-vault');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      if (!db.objectStoreNames.contains('desk')) return (db.close(), 0);
      const keys: unknown[] = await new Promise((resolve, reject) => {
        const request = db.transaction('desk').objectStore('desk').getAll();
        request.onsuccess = () => resolve(request.result as unknown[]);
        request.onerror = () => reject(request.error);
      });
      db.close();
      return keys.filter((each) => each instanceof CryptoKey && !each.extractable).length;
    });
  expect(await deskKeys()).toBeLessThanOrEqual(0);

  // A session made without the password: nothing of the Desk, while boards and the Inbox are as they were.
  await signInWithoutKeys(page, EMAIL, PASSWORD);
  await page.goto('/desk');
  await expect(page.getByRole('heading', { name: 'Unlock to see this' })).toBeVisible();
  await expect(page.getByText(mine)).toHaveCount(0);
  await expect(page.getByLabel('Add a card')).toHaveCount(0);
  await page.goto('/inbox');
  await expect(page.getByRole('heading', { name: 'Inbox' }).first()).toBeVisible();

  // Unlocked with the password, the Desk opens, and stays open, with the Desk key kept as a key that cannot be read back.
  await page.goto('/desk');
  const unlock = page.getByRole('form', { name: 'Unlock' });
  await unlock.getByLabel('Your password').fill(PASSWORD);
  await unlock.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByRole('link', { name: mine, exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await page.reload();
  await expect(page.getByRole('link', { name: mine, exact: true })).toBeVisible();
  await expect.poll(deskKeys).toBe(1);

  // Reminders for a Desk the server cannot read (task 14.6). With reminders on, a card with a date and a time makes the device tell the server when it is due, and only
  // that: the request holds instants and no word of the card.
  expect(
    (
      await page.request.patch('/api/settings', {
        headers: { origin },
        data: { remindersOn: true },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/desk');
  const plumber = `Call the plumber (${browserName})`;
  const slots = page.waitForRequest(
    (request) => request.url().endsWith('/api/reminders/slots') && request.method() === 'PUT',
    { timeout: 30_000 },
  );
  await page.getByLabel('Add a card').fill(plumber);
  await page.getByLabel('Add a card').press('Enter');
  await page.getByRole('link', { name: plumber, exact: true }).click();
  const detail = page.getByRole('region', { name: 'Card' });
  await detail.getByRole('button', { name: 'Set a due date' }).click();
  await page.getByRole('button', { name: 'Tomorrow' }).click();
  await page.getByLabel('Time', { exact: true }).fill('09:30');
  await page.keyboard.press('Escape');
  const sent = (await slots).postDataJSON() as { slots: number[] };
  expect(Object.keys(sent)).toEqual(['slots']);
  expect(sent.slots.length).toBeGreaterThanOrEqual(1);
  for (const at of sent.slots) expect(Number.isInteger(at)).toBe(true);
  expect((await slots).postData()).not.toContain('plumber');

  // What the service worker is given to name a card is the person's choice on this device, and is gone at sign-out with the Desk key.
  const wakeDatabases = () =>
    page.evaluate(async () => (await indexedDB.databases()).map((each) => each.name));
  await page.evaluate(() => {
    const id = Object.keys(localStorage)
      .find((name) => name.startsWith('tusk.key.'))
      ?.slice('tusk.key.'.length);
    localStorage.setItem(`tusk.wake.${id}`, '1');
    window.dispatchEvent(new Event('tusk-settings-changed'));
  });
  await expect.poll(wakeDatabases).toContain('tusk-wake');
  await page.goto('/');
  await signOut(page);
  await expect.poll(wakeDatabases).not.toContain('tusk-wake');
  expect(await deskKeys()).toBeLessThanOrEqual(0);
});

test('the account is deleted from Settings with the password, says what goes first, and then is not there to sign in to', async ({
  page,
  browserName,
}) => {
  // Last, and once: the account is the one this instance has, and the key tests above are done with it.
  test.skip(
    browserName !== 'webkit',
    'the account is deleted once, at the end, in the last browser',
  );
  // (This instance's accounts are its own now, so when this runs alone there is none yet, and it makes the one it deletes.)
  await ensureAccount(page);
  await trySignIn(page, EMAIL, PASSWORD);
  await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible();
  await page.goto('/account?section=data');
  await page.getByRole('button', { name: 'Delete my account…' }).click();
  const form = page.getByRole('form', { name: 'Delete account' });
  await expect(form).toContainText('This deletes your account, your Desk');
  await expect(form).toContainText('Deleted account');
  // The wrong password deletes nothing.
  await form.getByLabel('Your password').fill('not the password at all');
  await form.getByRole('button', { name: 'Delete my account for good' }).click();
  await expect(form.getByRole('alert')).toContainText('not your password');
  await form.getByLabel('Your password').fill(PASSWORD);
  await form.getByRole('button', { name: 'Delete my account for good' }).click();
  await page.waitForURL((url) => url.pathname === '/');
  // The account is gone: its address and password sign in to nothing.
  await trySignIn(page, EMAIL, PASSWORD);
  await expect(page.getByText(/do not match|is incorrect/)).toBeVisible();
});
