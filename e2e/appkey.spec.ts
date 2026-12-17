import { expect, test } from '@playwright/test';
import { EMAIL, PASSWORD, ensureAccount, signInValueFor, signOut, trySignIn } from './helpers';

/**
 * The app key, standalone (RFC 0001 §3.1, task 20.2): the password a person signs in with opens their keys in this browser, so a sign-in after the first
 * shows no kit and asks nothing more; a session the page did not open them in (made over the API here, as a passkey would) is locked, says so, and opens
 * with the password. The account is the instance's one, made by `ensureAccount`, which keeps its kit the first time.
 */
test.describe.configure({ mode: 'serial' });

test('a sign-in after the first opens the keys with the password, with no kit and nothing more to ask', async ({
  page,
}) => {
  await ensureAccount(page);
  await trySignIn(page, EMAIL, PASSWORD);
  await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Save your recovery kit' })).toHaveCount(0);
  await page.goto('/desk');
  await expect(page.getByRole('heading', { name: 'Unlock to see this' })).toHaveCount(0);
  await signOut(page);
});

test('a session whose keys this browser has not opened is locked, says so, and opens with the password', async ({
  page,
}) => {
  await ensureAccount(page);
  // Signed in over the API: the session is there, and the page never had the password to open the keys with.
  // Sign-in is rate-limited from one address, which both browsers share: told so, it waits the window out, as `trySignIn` does.
  const value = await signInValueFor(page.request, EMAIL, PASSWORD);
  let signedIn = await page.request.post('/api/auth/sign-in/email', {
    data: { email: EMAIL, password: value },
  });
  for (let attempt = 0; signedIn.status() === 429 && attempt < 3; attempt++) {
    await page.waitForTimeout(10_500);
    signedIn = await page.request.post('/api/auth/sign-in/email', {
      data: { email: EMAIL, password: value },
    });
  }
  expect(signedIn.ok()).toBe(true);
  await page.goto('/desk');
  await expect(page.getByRole('heading', { name: 'Unlock to see this' })).toBeVisible();
  const locked = page.getByRole('form', { name: 'Unlock' });

  await locked.getByLabel('Your password').fill('not the password at all');
  await locked.getByRole('button', { name: 'Unlock' }).click();
  await expect(locked.getByText('That does not unlock Tusk.')).toBeVisible();

  await locked.getByLabel('Your password').fill(PASSWORD);
  await locked.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByRole('heading', { name: 'Unlock to see this' })).toHaveCount(0);
  // Opened for this session: a reload keeps it open.
  await page.reload();
  await expect(page.getByRole('button', { name: 'User menu' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Unlock to see this' })).toHaveCount(0);
  await signOut(page);
});
