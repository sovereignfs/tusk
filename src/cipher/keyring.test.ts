import { describe, expect, it } from 'vitest';
import { KEY_RECORD } from '../workspaces/keys';
import { isSealedContent, openContent, readSealed, sealContent } from './content';
import {
  type Keyring,
  latestEpoch,
  newKeyring,
  nextEpoch,
  unwrapKeyring,
  wrapKeyring,
} from './keyring';

/**
 * A workspace's or a board's keys in the browser (RFC 0001 §3.3, task 20.4): a holder's record opens only for that holder and that container, and content
 * opens only for the container, row and column it was sealed for, under the epoch it says, with every epoch the holder was given.
 */
const appKey = () =>
  crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
const ada = {
  accountId: crypto.randomUUID(),
  scope: 'board' as const,
  scopeId: crypto.randomUUID(),
};
const target = {
  scope: 'board' as const,
  scopeId: ada.scopeId,
  table: 'card',
  row: crypto.randomUUID(),
  column: 'title',
};
const same = (a: Keyring, b: Keyring) =>
  [...a.keys()].length === [...b.keys()].length &&
  [...a].every(([epoch, key]) => b.get(epoch)?.every((byte, i) => byte === key[i]));

describe('a keyring and a holder’s record of it', () => {
  it('opens for its holder and container, keeps every epoch, and is in the form the server takes', async () => {
    const key = await appKey();
    const ring = nextEpoch(nextEpoch(newKeyring()));
    expect(latestEpoch(ring)).toBe(3);
    const record = await wrapKeyring(ring, key, ada);
    expect(KEY_RECORD.test(record)).toBe(true);
    expect(same(await unwrapKeyring(record, key, ada), ring)).toBe(true);
  });

  it('does not open for another holder, another container, another kind of container, or under another app key', async () => {
    const key = await appKey();
    const record = await wrapKeyring(newKeyring(), key, ada);
    for (const holder of [
      { ...ada, accountId: crypto.randomUUID() },
      { ...ada, scopeId: crypto.randomUUID() },
      { ...ada, scope: 'workspace' as const },
    ])
      await expect(unwrapKeyring(record, key, holder)).rejects.toMatchObject({ kind: 'wrong_key' });
    await expect(unwrapKeyring(record, await appKey(), ada)).rejects.toMatchObject({
      kind: 'wrong_key',
    });
    await expect(unwrapKeyring('not a record', key, ada)).rejects.toMatchObject({
      kind: 'malformed',
    });
  });
});

describe('content sealed under a keyring', () => {
  it('opens as it was written, under the epoch it names, and says what it is for', async () => {
    const ring = nextEpoch(newKeyring());
    const first = await sealContent(ring, 1, target, 'Fix the login');
    const second = await sealContent(ring, 2, target, 'Fix the login, again ✓');
    expect(isSealedContent(first)).toBe(true);
    expect(first.startsWith(`b1.1.board.${target.scopeId}.card.${target.row}.title.`)).toBe(true);
    expect(second.startsWith('b1.2.')).toBe(true);
    expect(first).not.toContain('login');
    expect(readSealed(second)).toMatchObject({ epoch: 2, target });
    expect(await openContent(ring, first)).toBe('Fix the login');
    expect(await openContent(ring, second, { row: target.row, column: 'title' })).toBe(
      'Fix the login, again ✓',
    );
  });

  it('refuses a value opened where it does not belong, a form rewritten to say another target or epoch, an epoch not held, and text', async () => {
    const ring = nextEpoch(newKeyring());
    const sealed = await sealContent(ring, 2, target, 'Secret');
    // Where it is found is not where it says it is for.
    for (const elsewhere of [
      { row: crypto.randomUUID() },
      { column: 'description' },
      { table: 'comment' },
    ])
      await expect(openContent(ring, sealed, elsewhere)).rejects.toMatchObject({
        kind: 'wrong_key',
      });
    // The form rewritten to say another row, column or epoch: the ciphertext is bound to what it was sealed for, and does not open.
    for (const rewritten of [
      sealed.replace(target.row, crypto.randomUUID()),
      sealed.replace('.title.', '.description.'),
      sealed.replace(/^b1\.2\./, 'b1.1.'),
    ])
      await expect(openContent(ring, rewritten)).rejects.toMatchObject({ kind: 'wrong_key' });
    // Someone given only the first epoch does not open what was written under the second.
    await expect(
      openContent(new Map([[1, ring.get(1) as Uint8Array<ArrayBuffer>]]), sealed),
    ).rejects.toMatchObject({ kind: 'wrong_key' });
    for (const text of ['Secret', 'b1.x.abc', 'b1.0.abc', 'b1.1.'])
      await expect(openContent(ring, text)).rejects.toMatchObject({ kind: 'malformed' });
    expect(isSealedContent('Secret')).toBe(false);
    expect(readSealed('Secret')).toBeUndefined();
  });
});
