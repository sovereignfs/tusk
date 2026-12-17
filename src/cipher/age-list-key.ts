import * as age from 'age-encryption';
import { fromBase64Url, toBase64Url } from './base64';
import { CipherError } from './errors';
import { LIST_KEY_BYTES } from './list-key';

/**
 * **The old way a list key was wrapped, read only to move a Desk off it** (RFC 0001 §7.2, task 20.3): to a person's age recipient, as base64url text of an age
 * file. A Desk sealed so is opened once with the age key and its list keys are wrapped again under the Desk key (`list-key.ts`). Nothing is wrapped this way
 * any more but by the tests that make such a Desk to move. **This file, `identity.ts`, `bech32.ts`, `device.ts` and `age-encryption` go in the minor release
 * after this one**, whose changelog says that every such Desk must have been opened once before.
 */
export { isAgeWrapped } from './age-form';

/** A list key wrapped to `recipient`, as base64url text (an age file). For the tests, which make a Desk of the old kind to move. */
export async function wrapAgeListKey(
  listKey: Uint8Array<ArrayBuffer>,
  recipient: string,
): Promise<string> {
  if (listKey.length !== LIST_KEY_BYTES) throw new CipherError('malformed');
  const encrypter = new age.Encrypter();
  encrypter.addRecipient(recipient);
  return toBase64Url(await encrypter.encrypt(listKey));
}

/**
 * The list key inside `wrapped`. **A key that is not the one it was wrapped to is `wrong_key`,** which is told apart from a value that is not a wrapped
 * key at all (`malformed`), so that a person who gave the wrong key is not told that their data is damaged.
 */
export async function unwrapAgeListKey(
  wrapped: string,
  identity: string | CryptoKey,
): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = fromBase64Url(wrapped);
  if (!bytes) throw new CipherError('malformed');
  const decrypter = new age.Decrypter();
  try {
    decrypter.addIdentity(identity);
  } catch {
    throw new CipherError('wrong_key');
  }
  let key: Uint8Array;
  try {
    key = await decrypter.decrypt(bytes);
  } catch (error) {
    // The library says that no identity matched in words; that is the one case that is the key's and not the value's.
    throw new CipherError(
      error instanceof Error && /no identity matched/i.test(error.message)
        ? 'wrong_key'
        : 'malformed',
    );
  }
  if (key.length !== LIST_KEY_BYTES) throw new CipherError('malformed');
  return Uint8Array.from(key);
}
