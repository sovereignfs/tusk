import { aad, unwrapBytes, wrapBytes } from './wrap';

/**
 * The key of a Desk list (DESIGN.md §9.2, RFC 0001 §3.2): 32 random bytes that encrypt the fields of the list's cards, **wrapped under the person's Desk key**
 * (`desk-key.ts`) with the list's id in the authenticated data, so that the server can keep it (the list's field `key`) and cannot open it, and cannot give
 * one list's key to another. It syncs, is purged and comes back with the list. The form is `wrap.ts`'s, version 2 (an age file, the old form, is told apart by
 * `isAgeWrapped`).
 */
export const LIST_KEY_BYTES = 32;
const VERSION = 2;

export function newListKey(): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(LIST_KEY_BYTES));
}

const bound = (listId: string) => aad(['tusk-list-key', 1, listId]);

/** A list key wrapped under the Desk key, for the list `listId`. */
export function wrapListKey(
  listKey: Uint8Array<ArrayBuffer>,
  deskKey: CryptoKey,
  listId: string,
): Promise<string> {
  return wrapBytes(VERSION, listKey, deskKey, bound(listId));
}

/** The list key inside `wrapped`. `wrong_key` for a Desk key that is not the one, or a list that is not the one; `malformed` for what is not a list key. */
export function unwrapListKey(
  wrapped: string,
  deskKey: CryptoKey,
  listId: string,
): Promise<Uint8Array<ArrayBuffer>> {
  return unwrapBytes(VERSION, wrapped, LIST_KEY_BYTES, deskKey, bound(listId));
}
