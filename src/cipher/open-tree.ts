import { openContent } from './content';
import type { KeyScope, Keyring } from './keyring';
import { readSealed } from './sealed-form';

/**
 * **What the server sends of a workspace or a board, opened in the browser** (RFC 0001 §2, task 20.4): any answer (a board, a card's dialog, the archived
 * cards, the workspaces) is walked, and **every sealed value is opened where it is found**, with the key of the container it says it is for. Because the
 * form says its target (`sealed-form.ts`), one walk serves every answer, and no screen needs to know which of its fields were sealed.
 *
 * A value is opened only where it belongs: in an object with an `id`, a value must be for that row, and in any object, for the column its key names (a
 * value's key is its column, which for content is one word in both). A value whose key this person does not hold, or that does not open there, becomes
 * `WAITING`: a person sees that it is there and cannot be read yet, never ciphertext. Text that is not sealed is left as it is.
 */
export const WAITING = 'Waiting for its key';

export type RingOf = (scope: KeyScope, scopeId: string) => Keyring | undefined;

export interface Opened<T> {
  readonly value: T;
  /** How many sealed values could not be opened. */
  readonly waiting: number;
}

export async function openTree<T>(value: T, ringOf: RingOf): Promise<Opened<T>> {
  let waiting = 0;
  const open = async (text: string, where: { row?: string; column?: string }) => {
    const read = readSealed(text);
    if (!read) return text;
    const ring = ringOf(read.target.scope, read.target.scopeId);
    if (!ring) {
      waiting += 1;
      return WAITING;
    }
    try {
      return await openContent(ring, text, where);
    } catch {
      waiting += 1;
      return WAITING;
    }
  };
  const walk = async (node: unknown, column?: string, row?: string): Promise<unknown> => {
    if (typeof node === 'string') return open(node, { row, column });
    if (Array.isArray(node)) return Promise.all(node.map((each) => walk(each, column, row)));
    if (node === null || typeof node !== 'object') return node;
    const record = node as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id : undefined;
    const out: Record<string, unknown> = {};
    for (const [key, each] of Object.entries(record))
      out[key] =
        typeof each === 'string' ? await open(each, { row: id, column: key }) : await walk(each);
    return out;
  };
  const opened = (await walk(value)) as T;
  return { value: opened, waiting };
}

/** Whether anything in `value` is sealed content: a tree with none is shown as it is, with nothing to wait for. */
export function hasSealed(value: unknown): boolean {
  if (typeof value === 'string') return readSealed(value) !== undefined;
  if (Array.isArray(value)) return value.some(hasSealed);
  if (value === null || typeof value !== 'object') return false;
  return Object.values(value as Record<string, unknown>).some(hasSealed);
}

/** `value` with every sealed value shown as `WAITING`, at once: what a screen shows for the moment it takes to open it. */
export function maskTree<T>(value: T): T {
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') return readSealed(node) ? WAITING : node;
    if (Array.isArray(node)) return node.map(walk);
    if (node === null || typeof node !== 'object') return node;
    return Object.fromEntries(
      Object.entries(node as Record<string, unknown>).map(([key, each]) => [key, walk(each)]),
    );
  };
  return walk(value) as T;
}
