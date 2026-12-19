import type { KeyScope } from '../keys';

/**
 * A value in the form of sealed content for a test of the server (task 20.4), which checks only the form (`content-check.ts`) and never opens one: the
 * bytes are not a ciphertext. A test that opens content seals it with `src/cipher/content.ts`.
 */
export function sealedFor(
  scope: KeyScope,
  scopeId: string,
  table: string,
  row: string,
  column: string,
  epoch = 1,
): string {
  return `b1.${epoch}.${scope}.${scopeId}.${table}.${row}.${column}.${'Q'.repeat(48)}`;
}
