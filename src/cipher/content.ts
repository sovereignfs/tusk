import { decryptBytes, encryptBytes, importDocumentKey } from '@sovereignfs/sdk/keys';
import { fromBase64Url, toBase64Url } from './base64';
import { CipherError } from './errors';
import type { Keyring } from './keyring';
import { type ContentTarget, FORM, PREFIX, readSealed } from './sealed-form';

export { type ContentTarget, isSealedContent, readSealed } from './sealed-form';

/**
 * **A workspace's or a board's content, sealed in the browser** (RFC 0001 §2, §3.3, task 20.4): a name, a title, a description, a comment, each sealed whole
 * with the SDK's `encryptBytes` under the container's key of one epoch, **bound to the container, the table, the row and the column**, with the epoch as the
 * version, so that the server cannot move a value to another row or field, or pass an old epoch's value off as a newer one, unnoticed.
 *
 * **The form says what it is for:** `b1.<epoch>.<scope>.<scopeId>.<table>.<row>.<column>.<base64url>`. The server checks a write by it without opening
 * anything (the value is for the row and column written, under the container's current epoch), and the browser opens any answer the same way (`open-tree.ts`),
 * checking that a value is where it says it is. The target in the form is also what the ciphertext is bound to, so a form rewritten to say another row
 * does not open. Nothing here talks to a server.
 */

const documentOf = (target: ContentTarget) =>
  JSON.stringify([
    'tusk-content',
    1,
    target.scope,
    target.scopeId,
    target.table,
    target.row,
    target.column,
  ]);

const keyOf = async (ring: Keyring, epoch: number) => {
  const raw = ring.get(epoch);
  if (!raw) throw new CipherError('wrong_key');
  const copy = raw.slice();
  try {
    return await importDocumentKey(copy);
  } finally {
    copy.fill(0);
  }
};

/** `text` sealed for `target` under the keyring's epoch `epoch` (its latest, for a new write). */
export async function sealContent(
  ring: Keyring,
  epoch: number,
  target: ContentTarget,
  text: string,
): Promise<string> {
  const key = await keyOf(ring, epoch);
  const sealed = await encryptBytes(
    key,
    { documentId: documentOf(target), version: epoch },
    new TextEncoder().encode(text),
  );
  const where = [target.scope, target.scopeId, target.table, target.row, target.column].join('.');
  const value = `${PREFIX}.${epoch}.${where}.${toBase64Url(new Uint8Array(sealed))}`;
  if (!FORM.test(value)) throw new CipherError('malformed');
  return value;
}

/**
 * The text sealed in `value`: `malformed` if it is not sealed content, `wrong_key` if this keyring does not open it. With `expected`, a value that says it is
 * for another target is `wrong_key` too, so that a value is opened only where it belongs.
 */
export async function openContent(
  ring: Keyring,
  value: string,
  expected?: Partial<ContentTarget>,
): Promise<string> {
  const read = readSealed(value);
  const bytes = read ? fromBase64Url(read.ciphertext) : null;
  if (!read || !bytes) throw new CipherError('malformed');
  if (expected)
    for (const [name, want] of Object.entries(expected))
      if (want !== undefined && read.target[name as keyof ContentTarget] !== want)
        throw new CipherError('wrong_key');
  const key = await keyOf(ring, read.epoch);
  let opened: Uint8Array;
  try {
    opened = await decryptBytes(
      key,
      { documentId: documentOf(read.target), version: read.epoch },
      bytes,
    );
  } catch {
    throw new CipherError('wrong_key');
  }
  return new TextDecoder().decode(opened);
}
