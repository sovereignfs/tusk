import { expect, test, type APIRequestContext } from '@playwright/test';
import { deskOnServer, sendAsDevice } from './desk';
import { EMAIL, PASSWORD, deskReady, ensureAccount, signInValueFor, trySignIn } from './helpers';

/**
 * The sync endpoint, as a signed-in device reaches it over HTTP (task 13.2): the built server, a real session, a real database. The rules are held
 * by the data-layer tests on all three databases; this shows that the route is wired to them and that a browser's request is let in as it should be.
 * **Every Desk is sealed** (RFC 0001 §3.2): a plain field is refused, and a device's mutation is sealed in the page before it is sent (`desk.ts`).
 */

/** Signs this request context in. Sign-in is rate limited per address, so a limited attempt waits. */
async function signIn(request: APIRequestContext, origin: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const reply = await request.post('/api/auth/sign-in/email', {
      headers: { origin },
      data: { email: EMAIL, password: await signInValueFor(request, EMAIL, PASSWORD) },
    });
    if (reply.ok()) return;
    expect(reply.status()).toBe(429);
    await new Promise((resolve) => setTimeout(resolve, 10_500));
  }
  throw new Error('could not sign in');
}

test('a device applies a mutation and is sent it back, and the route is for the signed-in only', async ({
  page,
  request,
  baseURL,
}) => {
  const origin = new URL(baseURL ?? 'http://localhost').origin;
  const listId = crypto.randomUUID();
  const mutationId = crypto.randomUUID();
  const mutation = {
    mutationId,
    changes: [
      {
        table: 'desk_list' as const,
        id: listId,
        position: 'a0',
        fields: { title: { v: 'From a browser test' } },
      },
    ],
  };
  const sent = { protocol: 2, cursor: 0, mutations: [mutation] };

  // Nobody is signed in yet: refused, and no cookie to be had by asking.
  const stranger = await request.post('/api/sync', { headers: { origin }, data: sent });
  expect(stranger.status()).toBe(401);

  await ensureAccount(page);
  await signIn(request, origin);

  // From another site, even signed in: refused.
  const hostile = await request.post('/api/sync', {
    headers: { origin: 'https://evil.example.com' },
    data: sent,
  });
  expect(hostile.status()).toBe(403);

  // A device of this person: the Desk is sealed once it has been opened, and then a field in the clear is refused, and nothing is kept of it.
  await trySignIn(page, EMAIL, PASSWORD);
  await page.goto('/desk');
  await deskReady(page, page.getByRole('navigation', { name: 'Lists' }).getByRole('link'));
  await expect
    .poll(async () => (await (await page.request.get('/api/encryption')).json()).mode)
    .toBe('personal');
  const plain = await (await request.post('/api/sync', { headers: { origin }, data: sent })).json();
  expect(plain.results).toEqual([{ mutationId, status: 'refused', code: 'invalid' }]);

  // Sealed in the page, as the device does, it is applied, and is sent back as ciphertext that the device opens.
  const answer = await sendAsDevice(page, [mutation]);
  expect(answer.results).toEqual([{ mutationId, status: 'applied', seq: expect.any(Number) }]);
  const raw = await (
    await request.post('/api/sync', {
      headers: { origin },
      data: { protocol: 2, cursor: 0, mutations: [], limit: 2000 },
    })
  ).text();
  expect(raw).not.toContain('From a browser test');
  expect((await deskOnServer(page)).find((row) => row.id === listId)).toMatchObject({
    table: 'desk_list',
    fields: { title: { v: 'From a browser test' } },
  });

  // Sent again, as a device does after a lost answer: answered the same, and nothing new.
  const again = await sendAsDevice(page, [mutation]);
  expect(again.results).toEqual(answer.results);

  // A device that speaks another protocol is told to update.
  const old = await request.post('/api/sync', {
    headers: { origin },
    data: { ...sent, protocol: 0 },
  });
  expect(old.status()).toBe(426);
});
