import type { KeyScope } from './keyring';

/**
 * The form of a sealed workspace or board value, **read without any key** (RFC 0001 §2, task 20.4): what the server's validators check, and what the browser
 * reads to know which key opens a value. Pure, and loads nothing of the SDK, so that the server imports it. The cipher is `content.ts`.
 *
 * `b1.<epoch>.<scope>.<scopeId>.<table>.<row>.<column>.<base64url>`: the epoch that opens it, and the container, table, row and column it is bound to.
 */
export interface ContentTarget {
  readonly scope: KeyScope;
  readonly scopeId: string;
  readonly table: string;
  readonly row: string;
  readonly column: string;
}

export const PREFIX = 'b1';
const NAME = '[a-z][a-z_]{0,30}';
const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const FORM = new RegExp(
  `^b1\\.([1-9][0-9]{0,9})\\.(workspace|board)\\.(${ID})\\.(${NAME})\\.(${ID})\\.(${NAME})\\.([A-Za-z0-9_-]+)$`,
);

/** What a sealed value says it is: its epoch and target. `undefined` for anything that is not sealed content, by its form alone. */
export function readSealed(
  value: string,
): { epoch: number; target: ContentTarget; ciphertext: string } | undefined {
  const match = FORM.exec(value);
  if (!match) return undefined;
  const [, epoch, scope, scopeId, table, row, column, ciphertext] = match as unknown as string[];
  return {
    epoch: Number(epoch),
    target: { scope: scope as KeyScope, scopeId, table, row, column } as ContentTarget,
    ciphertext: ciphertext as string,
  };
}

/** Whether a stored value is sealed content, by its form alone: what the server's validators check, since they cannot open it. */
export const isSealedContent = (value: string): boolean => FORM.test(value);

/** Whether anything in `value` is sealed content: a tree with none is shown as it is, with nothing to wait for. */
export function hasSealed(value: unknown): boolean {
  if (typeof value === 'string') return readSealed(value) !== undefined;
  if (Array.isArray(value)) return value.some(hasSealed);
  if (value === null || typeof value !== 'object') return false;
  return Object.values(value as Record<string, unknown>).some(hasSealed);
}
