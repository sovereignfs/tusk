import { aad, unwrapBytes, wrapBytes } from './wrap';
import { CipherError } from './errors';

/**
 * **A workspace's or a board's keyring** (RFC 0001 §3.3, task 20.4): every epoch of its key, 32 random bytes each. A new epoch is made when someone stops
 * reading (slice (d)); a row keeps the epoch it was written under, so a holder keeps every epoch they were given, and someone added later reads what was
 * written before them.
 *
 * **A holder's record** is their keyring wrapped under their own app key, bound to them and to the container, in `wrap.ts`'s form, version 3: what
 * `content_key.record` holds, and the server cannot open. Inside, each epoch is 4 bytes of its number, big-endian, and its 32 bytes, in order.
 */
export type Keyring = ReadonlyMap<number, Uint8Array<ArrayBuffer>>;
export type KeyScope = 'workspace' | 'board';

const KEY_BYTES = 32;
const ENTRY_BYTES = 4 + KEY_BYTES;
const VERSION = 3;

const bound = (accountId: string, scope: KeyScope, scopeId: string) =>
  aad(['tusk-keyring', 1, accountId, scope, scopeId]);

/** A container's first keyring: epoch 1, fresh. */
export function newKeyring(): Keyring {
  return new Map([[1, crypto.getRandomValues(new Uint8Array(KEY_BYTES))]]);
}

/** The keyring's latest epoch: what a new write is sealed under. */
export function latestEpoch(ring: Keyring): number {
  let latest = 0;
  for (const epoch of ring.keys()) if (epoch > latest) latest = epoch;
  if (latest === 0) throw new CipherError('malformed');
  return latest;
}

/** The keyring with one more epoch, fresh, after its latest. */
export function nextEpoch(ring: Keyring): Keyring {
  const next = new Map(ring);
  next.set(latestEpoch(ring) + 1, crypto.getRandomValues(new Uint8Array(KEY_BYTES)));
  return next;
}

/** The holder's record of `ring`: wrapped under their app key, for them and this container alone. */
export async function wrapKeyring(
  ring: Keyring,
  appKey: CryptoKey,
  holder: { accountId: string; scope: KeyScope; scopeId: string },
): Promise<string> {
  const epochs = [...ring.keys()].sort((a, b) => a - b);
  const bytes = new Uint8Array(epochs.length * ENTRY_BYTES);
  const view = new DataView(bytes.buffer);
  epochs.forEach((epoch, index) => {
    const key = ring.get(epoch);
    if (!Number.isInteger(epoch) || epoch < 1 || epoch > 0xffffffff || key?.length !== KEY_BYTES)
      throw new CipherError('malformed');
    view.setUint32(index * ENTRY_BYTES, epoch);
    bytes.set(key, index * ENTRY_BYTES + 4);
  });
  try {
    return await wrapBytes(
      VERSION,
      bytes,
      appKey,
      bound(holder.accountId, holder.scope, holder.scopeId),
    );
  } finally {
    bytes.fill(0);
  }
}

/** The keyring in a holder's record: `wrong_key` if it is not theirs, or not this container's; `malformed` if it is not a record. */
export async function unwrapKeyring(
  record: string,
  appKey: CryptoKey,
  holder: { accountId: string; scope: KeyScope; scopeId: string },
): Promise<Keyring> {
  const bytes = await unwrapBytes(
    VERSION,
    record,
    'any',
    appKey,
    bound(holder.accountId, holder.scope, holder.scopeId),
  );
  if (bytes.length % ENTRY_BYTES !== 0) throw new CipherError('malformed');
  const view = new DataView(bytes.buffer);
  const ring = new Map<number, Uint8Array<ArrayBuffer>>();
  for (let at = 0; at < bytes.length; at += ENTRY_BYTES) {
    const epoch = view.getUint32(at);
    if (epoch < 1 || ring.has(epoch)) throw new CipherError('malformed');
    ring.set(epoch, bytes.slice(at + 4, at + ENTRY_BYTES));
  }
  bytes.fill(0);
  return ring;
}
