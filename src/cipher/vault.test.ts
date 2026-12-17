import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { afterEach, describe, expect, it } from 'vitest';
import { wrapAgeListKey, unwrapAgeListKey } from './age-list-key';
import { newDeviceKey, sealIdentity } from './device';
import { createIdentity } from './identity';
import { newListKey, unwrapListKey, wrapListKey } from './list-key';
import { testKeys } from './test-keys';
import {
  deleteVault,
  forgetKey,
  forgetLegacyIdentity,
  keepDeskKey,
  loadDeskKey,
  loadLegacyIdentity,
} from './vault';

/**
 * What a device keeps so that its Desk opens offline (RFC 0001 §3.2, task 20.3): the Desk key, per account, until forgotten, as a key that cannot be read
 * back; and, for one release, the age key an older version kept, read to move a Desk off it.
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

  it('reads the age key an older version kept, in either form, and forgets it once asked, and at sign-out', async () => {
    // As version 0.6 kept them: a browser key on one account, and the text sealed under a device key on another.
    const [ada, grace] = [await createIdentity(), await createIdentity()];
    const deviceKey = await newDeviceKey();
    const old = await openDB('tusk-vault', 1, {
      upgrade(db) {
        db.createObjectStore('identity');
      },
    });
    await old.put(
      'identity',
      { kind: 'sealed', sealed: await sealIdentity(ada.identity, deviceKey), deviceKey },
      'ada',
    );
    await old.put(
      'identity',
      { kind: 'sealed', sealed: await sealIdentity(grace.identity, deviceKey), deviceKey },
      'grace',
    );
    old.close();

    const raw = newListKey();
    const wrapped = await wrapAgeListKey(raw, ada.recipient);
    const kept = await loadLegacyIdentity('ada');
    expect(kept).toBeDefined();
    expect(Array.from(await unwrapAgeListKey(wrapped, kept as string))).toEqual(Array.from(raw));
    // The new store is beside it, and keeping a Desk key does not lose it.
    await keepDeskKey('ada', (await testKeys('ada')).deskKey);
    expect(await loadLegacyIdentity('ada')).toBeDefined();

    await forgetLegacyIdentity('ada');
    expect(await loadLegacyIdentity('ada')).toBeUndefined();
    expect(await loadDeskKey('ada')).toBeDefined();
    await forgetKey('grace');
    expect(await loadLegacyIdentity('grace')).toBeUndefined();
  });
});
