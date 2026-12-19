import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { afterEach, describe, expect, it } from 'vitest';
import { newListKey, unwrapListKey, wrapListKey } from './list-key';
import { testKeys } from './test-keys';
import { deleteVault, forgetKey, keepDeskKey, loadDeskKey } from './vault';

/**
 * What a device keeps so that its Desk opens offline (RFC 0001 §3.2, task 20.3): the Desk key, per account, until forgotten, as a key that cannot be read
 * back. The age key an older version kept is no longer read, and is deleted at sign-out (task 20.6).
 */
afterEach(async () => deleteVault());

describe('the device’s vault', () => {
  it('keeps an account’s Desk key, which cannot be read back, and gives back the same key', async () => {
    const { deskKey } = await testKeys('ada');
    await keepDeskKey('ada', deskKey);
    const back = await loadDeskKey('ada');
    expect(back).toBeInstanceOf(CryptoKey);
    expect(back?.extractable).toBe(false);
    // The same key: what one wraps, the other opens.
    const raw = newListKey();
    const wrapped = await wrapListKey(raw, deskKey, 'list');
    expect(Array.from(await unwrapListKey(wrapped, back as CryptoKey, 'list'))).toEqual(
      Array.from(raw),
    );
  });

  it('keeps one account’s key apart from another’s, and forgets one without the other', async () => {
    const [ada, grace] = [await testKeys('ada'), await testKeys('grace')];
    await keepDeskKey('ada', ada.deskKey);
    await keepDeskKey('grace', grace.deskKey);
    await forgetKey('ada');
    expect(await loadDeskKey('ada')).toBeUndefined();
    expect(await loadDeskKey('grace')).toBeDefined();
    // Forgetting what was never kept is not an error.
    await forgetKey('nobody');
    expect(await loadDeskKey('nobody')).toBeUndefined();
  });

  it('opens over what an older version kept, and deletes the age key it kept at sign-out', async () => {
    // As version 0.6 left it: an age key in a store of its own, which this version no longer reads.
    const old = await openDB('tusk-vault', 1, {
      upgrade(db) {
        db.createObjectStore('identity');
      },
    });
    await old.put('identity', { kind: 'key', key: 'AGE-SECRET-KEY-1' }, 'grace');
    old.close();
    await keepDeskKey('grace', (await testKeys('grace')).deskKey);
    expect(await loadDeskKey('grace')).toBeDefined();
    await forgetKey('grace');
    const after = await openDB('tusk-vault');
    expect(await after.get('identity', 'grace')).toBeUndefined();
    after.close();
  });
});
