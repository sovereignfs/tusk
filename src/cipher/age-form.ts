import { toBase64Url } from './base64';

/**
 * Whether a list's key is in the old form, an age file (RFC 0001 §7.2): the text begins with the header every age file has. Apart from `age-list-key.ts` so
 * that the server, which checks the form and opens nothing, does not load age. It goes with that file, in the minor release after this one.
 */
const AGE_HEADER = toBase64Url(new TextEncoder().encode('age-encryption.org'));

export const isAgeWrapped = (wrapped: string): boolean => wrapped.startsWith(AGE_HEADER);
