import { build } from 'esbuild';
import { expect, test } from '@playwright/test';

/**
 * The cipher in the browsers that are supported (tasks 14.1 and 20.3, DESIGN.md §9.2, RFC 0001 §3.2): `src/cipher/` bundled as it would be and run in
 * Chromium and in WebKit, which is Safari's engine. It is not the app that is run but the cryptography alone, so that what a browser cannot do is found here
 * and not by a person. The chain is the app key (a browser key that cannot be read back, as the SDK gives it), the Desk key under it, **kept in IndexedDB and
 * given back by both browsers**, a list key under that, and a field under the list key; and, for the move, a list key in the old form opened with an age key
 * kept as an older version kept it.
 */
test.use({ viewport: { width: 800, height: 600 } });

let bundle = '';
test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `
        import * as identity from './src/cipher/identity';
        import * as ageListKey from './src/cipher/age-list-key';
        import * as deskKey from './src/cipher/desk-key';
        import * as listKey from './src/cipher/list-key';
        import * as field from './src/cipher/field';
        import * as device from './src/cipher/device';
        window.tuskCipher = { ...identity, ...ageListKey, ...deskKey, ...listKey, ...field, ...device };
      `,
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    write: false,
  });
  bundle = result.outputFiles[0]?.text ?? '';
});

test('the app key, the Desk key, a list key and a field work from end to end in this browser, and the Desk key is kept and given back', async ({
  page,
}) => {
  // A real origin, so that IndexedDB is available, with nothing on the page.
  await page.route('https://cipher.test/', (route) =>
    route.fulfill({ body: '<!doctype html><title>cipher</title>', contentType: 'text/html' }),
  );
  await page.goto('https://cipher.test/');
  await page.addScriptTag({ content: bundle });

  const result = await page.evaluate(async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the bundle puts its functions on the window, and this runs in the page
    const c = (window as any).tuskCipher;
    const out: Record<string, unknown> = {};
    const same = (a: Uint8Array, b: Uint8Array) =>
      a.length === b.length && a.every((v, i) => v === b[i]);

    const db: IDBDatabase = await new Promise((resolve, reject) => {
      const request = indexedDB.open('device', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('k');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const put = (k: string, v: unknown) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction('k', 'readwrite');
        tx.objectStore('k').put(v, k);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    const get = (k: string) =>
      new Promise<unknown>((resolve, reject) => {
        const request = db.transaction('k').objectStore('k').get(k);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });

    const appKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
    const made = await c.newDeskKey(appKey, 'ada');
    out.deskKeyHidden = made.key.extractable === false;
    // Kept as a device keeps it, and given back as a key: what the offline Desk opens with.
    await put('desk', made.key);
    const kept = (await get('desk')) as CryptoKey;
    out.kept = kept instanceof CryptoKey && kept.extractable === false;
    const opened = await c.openDeskKey(made.wrapped, appKey, 'ada');

    const key = c.newListKey();
    const wrapped = await c.wrapListKey(key, kept, 'home');
    out.unwrapped = same(await c.unwrapListKey(wrapped, opened, 'home'), key);
    try {
      await c.unwrapListKey(wrapped, kept, 'work');
      out.otherList = 'opened';
    } catch (error) {
      out.otherList = (error as { kind?: string }).kind;
    }

    const listKey = await c.importListKey(key);
    const here = { table: 'desk_card', id: 'a', field: 'title' };
    const sealed = await c.sealField(listKey, 'Buy 🍞', here);
    out.opened = (await c.openField(listKey, sealed, here)) === 'Buy 🍞';
    try {
      await c.openField(listKey, sealed, { ...here, id: 'b' });
      out.moved = 'opened';
    } catch (error) {
      out.moved = (error as { kind?: string }).kind;
    }

    // The move: a list key in the old form, opened with the age key an older version kept sealed under a device key, which both browsers store.
    const person = await c.createIdentity();
    const parsed = await c.parseIdentity(c.keyFile(person, new Date()));
    out.parsed = parsed.ok && parsed.identity === person.identity;
    const old = await c.wrapAgeListKey(key, person.recipient);
    out.ageForm = c.isAgeWrapped(old) && !c.isAgeWrapped(wrapped);
    const deviceKey = await c.newDeviceKey();
    await put('deviceKey', deviceKey);
    await put('sealed', await c.sealIdentity(person.identity, deviceKey));
    const identity = await c.openIdentity(
      (await get('sealed')) as string,
      (await get('deviceKey')) as CryptoKey,
    );
    out.oldOpened = same(await c.unwrapAgeListKey(old, identity), key);
    return out;
  });

  expect(result).toEqual({
    deskKeyHidden: true,
    kept: true,
    unwrapped: true,
    otherList: 'wrong_key',
    opened: true,
    moved: 'cannot_open',
    parsed: true,
    ageForm: true,
    oldOpened: true,
  });
});
