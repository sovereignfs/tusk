import type { SharedKeyRecord } from '@sovereignfs/sdk/keys';
import { fromBase64Url, toBase64Url } from './base64';
import { CipherError } from './errors';
import { type KeyScope, type Keyring, unwrapKeyring, wrapKeyring } from './keyring';

/**
 * **A keyring handed on** (RFC 0001 §3.4, task 20.4 slice (c)): one person's browser gives a workspace's or a board's keyring to someone else who can read it,
 * and the server, which carries it, cannot open it.
 *
 * What travels is a **hand-over key**, 32 fresh bytes made for this one hand-over, and the keyring wrapped under it in `keyring.ts`'s form, bound to the
 * recipient and the container. The hand-over key reaches the recipient one of two ways:
 *
 * - **through core** (suite mode): the SDK's `share` seals it to the recipient's receiving key and signs it with the sharer's, and `openShared` checks both.
 *   The SDK shares one 32-byte key per record, so a keyring of several epochs goes under the hand-over key rather than through `share` itself. The
 *   grant's record is both, packed (`packGrant`).
 * - **in a link** (standalone, part 3): the hand-over key is the link's secret, after `#`, which a browser never sends to a server.
 *
 * The recipient then keeps the keyring as their own record, under their own app key (`key.keep`), and the grant or link is used up.
 */

const KEY_BYTES = 32;

/** What a hand-over is for, as the SDK's `share` binds it: this container's keyring, and nothing else. */
export const handOnDocument = (scope: KeyScope, scopeId: string): string =>
  JSON.stringify(['tusk-keyring', 1, scope, scopeId]);

const asKey = (bytes: Uint8Array): Promise<CryptoKey> => {
  if (bytes.length !== KEY_BYTES) throw new CipherError('malformed');
  return crypto.subtle.importKey('raw', new Uint8Array(bytes), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
};

/** The keyring, wrapped under a hand-over key, for `holder` (the recipient) and this container alone. */
export async function wrapHanded(
  ring: Keyring,
  handOver: Uint8Array,
  holder: { accountId: string; scope: KeyScope; scopeId: string },
): Promise<string> {
  return wrapKeyring(ring, await asKey(handOver), holder);
}

/** The keyring a hand-over carries: `wrong_key` if it is not for this recipient and container, or not under this key. */
export async function unwrapHanded(
  wrapped: string,
  handOver: Uint8Array,
  holder: { accountId: string; scope: KeyScope; scopeId: string },
): Promise<Keyring> {
  return unwrapKeyring(wrapped, await asKey(handOver), holder);
}

/** A grant's record: the hand-over key as the SDK shared it, and the keyring under it, in one value of the alphabet a record takes. */
export function packGrant(shared: SharedKeyRecord, ring: string): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify({ v: 1, shared, ring })));
}

/** What `packGrant` made: `malformed` for anything else. `shared` is left for the SDK's `openShared` to check. */
export function unpackGrant(record: string): { shared: unknown; ring: string } {
  const bytes = fromBase64Url(record);
  if (!bytes) throw new CipherError('malformed');
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new CipherError('malformed');
  }
  if (
    typeof value !== 'object' ||
    value === null ||
    (value as { v?: unknown }).v !== 1 ||
    typeof (value as { ring?: unknown }).ring !== 'string' ||
    typeof (value as { shared?: unknown }).shared !== 'object'
  )
    throw new CipherError('malformed');
  const { shared, ring } = value as { shared: unknown; ring: string };
  return { shared, ring };
}
