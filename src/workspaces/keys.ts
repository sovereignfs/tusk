import type { Parsed } from '../access/parse';

/**
 * A workspace's or a board's key, as an operation carries it (RFC 0001 §3.3, task 20.4). Shared by the browser and the server, pure.
 *
 * The server keeps **a holder's record**: their keyring, every epoch of the key they were given, wrapped in their browser under their own app key. It is
 * opaque here: the server checks its form and size, and that it is the caller's own, and nothing else, since it has no key that opens it.
 */
export type KeyScope = 'workspace' | 'board';

/** A record's form: base64url, a version byte, a nonce and the wrapped keyring with its tag (`src/cipher/keyring.ts`). Room for many epochs. */
export const KEY_RECORD = /^[A-Za-z0-9_-]{40,16384}$/;

/** The key a container is made with: epoch 1, and the creator's record of it. */
export interface NewKey {
  readonly epoch: 1;
  readonly record: string;
}

/** `key` of a create operation: absent for a container that is not sealed (an instance under the operator key, until task 20.6), or the creator's first record. */
export function parseNewKey(value: unknown): Parsed<NewKey | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return { ok: false, reason: 'key: not a key' };
  const { epoch, record, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0)
    return { ok: false, reason: 'key: names something it does not take' };
  if (epoch !== 1) return { ok: false, reason: 'key: a new key is epoch 1' };
  if (typeof record !== 'string' || !KEY_RECORD.test(record))
    return { ok: false, reason: 'key: not a record' };
  return { ok: true, value: { epoch: 1, record } };
}
