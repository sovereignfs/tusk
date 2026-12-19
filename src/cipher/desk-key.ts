import { aad, unwrapBytes, wrapBytes } from './wrap';

/**
 * **The Desk key** (RFC 0001 §3.2 as amended in task 20.3): one per account, 32 random bytes made in the browser, under which every list key of the Desk is
 * wrapped (`list-key.ts`). **The server keeps it wrapped under the person's app key** (`account_settings.desk_key`), which the server never holds, so a
 * device that opens the app key gets it, and a device keeps it as a browser key that cannot be read back (`vault.ts`) until sign-out.
 *
 * It is there because the app key opens only with the server (the session's key secret, sdk §9.3), and the Desk works offline (§8): a device that has the
 * Desk key reads and writes its Desk, and makes lists, with no network, as a device that kept the age key did. The app key is what brings it to a new device.
 * The form is `wrap.ts`'s, version 1, bound to the account.
 */
const DESK_KEY_BYTES = 32;
const VERSION = 1;

const bound = (accountId: string) => aad(['tusk-desk-key', 1, accountId]);

/** A new Desk key, as the browser key it is used as, and wrapped under the app key for the server to keep. */
export async function newDeskKey(
  appKey: CryptoKey,
  accountId: string,
): Promise<{ key: CryptoKey; wrapped: string }> {
  const raw = crypto.getRandomValues(new Uint8Array(DESK_KEY_BYTES));
  try {
    return {
      key: await importDeskKey(raw),
      wrapped: await wrapBytes(VERSION, raw, appKey, bound(accountId)),
    };
  } finally {
    raw.fill(0);
  }
}

/** The Desk key inside the server's record, as a browser key that cannot be read back. `wrong_key` for an app key, or an account, that is not its. */
export async function openDeskKey(
  wrapped: string,
  appKey: CryptoKey,
  accountId: string,
): Promise<CryptoKey> {
  const raw = await unwrapBytes(VERSION, wrapped, DESK_KEY_BYTES, appKey, bound(accountId));
  try {
    return await importDeskKey(raw);
  } finally {
    raw.fill(0);
  }
}

const importDeskKey = (raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

/** The record's form, as the server checks it: base64url of the version, the nonce, the key and the tag. */
export const DESK_KEY_RECORD = /^[A-Za-z0-9_-]{82}$/;
