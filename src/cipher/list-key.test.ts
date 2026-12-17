import { describe, expect, it } from 'vitest';
import { fromBase64Url, toBase64Url } from './base64';
import { newDeskKey, openDeskKey, DESK_KEY_RECORD } from './desk-key';
import { LIST_KEY_BYTES, newListKey, unwrapListKey, wrapListKey } from './list-key';
import { testKeys } from './test-keys';

/**
 * The keys of a Desk (RFC 0001 §3.2, task 20.3): a list key wrapped under the Desk key, for its list, and the Desk key wrapped under the app key, for its
 * account. Each opens with its own key and for its own list or account, and nothing else; a wrong key is told apart from a damaged value.
 */
describe('a list key under the Desk key', () => {
  it('is 32 random bytes, new each time', () => {
    const a = newListKey();
    expect(a.length).toBe(LIST_KEY_BYTES);
    expect(Array.from(newListKey())).not.toEqual(Array.from(a));
  });

  it('opens with the Desk key for its own list, and is two different values wrapped twice', async () => {
    const { deskKey } = await testKeys('ada');
    const raw = newListKey();
    const wrapped = await wrapListKey(raw, deskKey, 'home');
    // In the sync validator's alphabet and length, which take nothing else.
    expect(wrapped).toMatch(/^[A-Za-z0-9_-]{82}$/);
    expect(Array.from(await unwrapListKey(wrapped, deskKey, 'home'))).toEqual(Array.from(raw));
    expect(await wrapListKey(raw, deskKey, 'home')).not.toBe(wrapped);
  });

  it('does not open for another list, or with another Desk key, and a damaged value is told apart', async () => {
    const [ada, grace] = [await testKeys('ada'), await testKeys('grace')];
    const wrapped = await wrapListKey(newListKey(), ada.deskKey, 'home');
    await expect(unwrapListKey(wrapped, ada.deskKey, 'work')).rejects.toMatchObject({
      kind: 'wrong_key',
    });
    await expect(unwrapListKey(wrapped, grace.deskKey, 'home')).rejects.toMatchObject({
      kind: 'wrong_key',
    });
    await expect(unwrapListKey('not base64!', ada.deskKey, 'home')).rejects.toMatchObject({
      kind: 'malformed',
    });
    const bytes = fromBase64Url(wrapped) ?? new Uint8Array();
    await expect(
      unwrapListKey(toBase64Url(bytes.subarray(0, bytes.length - 1)), ada.deskKey, 'home'),
    ).rejects.toMatchObject({ kind: 'malformed' });
    // A Desk key's record is not a list key, though both are 32 bytes under an AES key.
    const desk = await newDeskKey(ada.appKey, 'ada');
    await expect(unwrapListKey(desk.wrapped, ada.appKey, 'home')).rejects.toMatchObject({
      kind: 'malformed',
    });
  });
});

describe('the Desk key under the app key', () => {
  it('opens with the app key for its own account, as a key that cannot be read back, and is the same key', async () => {
    const { appKey } = await testKeys('ada');
    const made = await newDeskKey(appKey, 'ada');
    expect(made.wrapped).toMatch(DESK_KEY_RECORD);
    expect(made.key.extractable).toBe(false);
    const opened = await openDeskKey(made.wrapped, appKey, 'ada');
    expect(opened.extractable).toBe(false);
    const raw = newListKey();
    expect(
      Array.from(await unwrapListKey(await wrapListKey(raw, made.key, 'l'), opened, 'l')),
    ).toEqual(Array.from(raw));
  });

  it('does not open for another account or with another app key', async () => {
    const [ada, grace] = [await testKeys('ada'), await testKeys('grace')];
    const made = await newDeskKey(ada.appKey, 'ada');
    await expect(openDeskKey(made.wrapped, ada.appKey, 'grace')).rejects.toMatchObject({
      kind: 'wrong_key',
    });
    await expect(openDeskKey(made.wrapped, grace.appKey, 'ada')).rejects.toMatchObject({
      kind: 'wrong_key',
    });
  });
});
