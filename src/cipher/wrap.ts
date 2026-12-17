import { fromBase64Url, toBase64Url } from './base64';
import { CipherError } from './errors';

/**
 * A key wrapped under another (RFC 0001 §3.2, task 20.3): AES-256-GCM with a random 96-bit nonce and **what the key is for in the authenticated data**, in the
 * field cipher's form (`field.ts`): base64url, no padding, of `version (1 byte) ‖ nonce (12) ‖ ciphertext ‖ tag (16)`, nothing in it but the alphabet the sync
 * validator takes. The version byte says which kind of key it is, so that one kind is never read as another.
 */
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export async function wrapBytes(
  version: number,
  bytes: Uint8Array<ArrayBuffer>,
  under: CryptoKey,
  aad: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad }, under, bytes),
  );
  const out = new Uint8Array(1 + NONCE_BYTES + sealed.length);
  out[0] = version;
  out.set(nonce, 1);
  out.set(sealed, 1 + NONCE_BYTES);
  return toBase64Url(out);
}

/**
 * The bytes inside `wrapped`, of `length`. **A value in the form that does not open is `wrong_key`** (the key it was wrapped under is not this one, or it is
 * not the thing it is said to be for), told apart from a value that is not in the form at all (`malformed`).
 */
export async function unwrapBytes(
  version: number,
  wrapped: string,
  /** The bytes' length, or `'any'` for a value whose length says what it holds (a keyring, `keyring.ts`), which the caller then checks. */
  length: number | 'any',
  under: CryptoKey,
  aad: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = fromBase64Url(wrapped);
  const overhead = 1 + NONCE_BYTES + TAG_BYTES;
  if (
    !bytes ||
    (length === 'any' ? bytes.length <= overhead : bytes.length !== overhead + length) ||
    bytes[0] !== version
  )
    throw new CipherError('malformed');
  let opened: ArrayBuffer;
  try {
    opened = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.subarray(1, 1 + NONCE_BYTES), additionalData: aad },
      under,
      bytes.subarray(1 + NONCE_BYTES),
    );
  } catch {
    throw new CipherError('wrong_key');
  }
  return new Uint8Array(opened);
}

export const aad = (parts: readonly (string | number)[]): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(JSON.stringify(parts));
