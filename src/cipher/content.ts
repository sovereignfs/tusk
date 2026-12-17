import { decryptBytes, encryptBytes, importDocumentKey } from '@sovereignfs/sdk/keys';
import { fromBase64Url, toBase64Url } from './base64';
import { CipherError } from './errors';
import type { KeyScope, Keyring } from './keyring';

/**
 * **A workspace's or a board's content, sealed in the browser** (RFC 0001 §2, §3.3, task 20.4): a name, a title, a description, a comment, each sealed whole
 * with the SDK's `encryptBytes` under the container's key of one epoch, **bound to the container, the table, the row and the column**, with the epoch as the
 * version, so that the server cannot move a value to another row or field, or pass an old epoch's value off as a newer one, unnoticed.
 *
 * Stored as `b1.<epoch>.<base64url>`: the epoch says which key opens it, and the prefix tells it from text. Nothing here talks to a server.
 */
export interface ContentTarget {
  readonly scope: KeyScope;
  readonly scopeId: string;
  readonly table: string;
  readonly row: string;
  readonly column: string;
}

const PREFIX = 'b1';
const FORM = /^b1\.([1-9][0-9]{0,9})\.([A-Za-z0-9_-]+)$/;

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

/** Whether a stored value is sealed content, by its form alone: what the server's validators check, since they cannot open it. */
export const isSealedContent = (value: string): boolean => FORM.test(value);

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
  return `${PREFIX}.${epoch}.${toBase64Url(new Uint8Array(sealed))}`;
}

/** The text sealed in `value` for `target`: `malformed` if it is not sealed content, `wrong_key` if this keyring does not open it for this target. */
export async function openContent(
  ring: Keyring,
  target: ContentTarget,
  value: string,
): Promise<string> {
  const match = FORM.exec(value);
  const bytes = match?.[2] ? fromBase64Url(match[2]) : null;
  if (!match || !bytes) throw new CipherError('malformed');
  const epoch = Number(match[1]);
  const key = await keyOf(ring, epoch);
  let opened: Uint8Array;
  try {
    opened = await decryptBytes(key, { documentId: documentOf(target), version: epoch }, bytes);
  } catch {
    throw new CipherError('wrong_key');
  }
  return new TextDecoder().decode(opened);
}
