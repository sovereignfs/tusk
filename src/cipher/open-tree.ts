import { openContent } from './content';
import type { KeyScope, Keyring } from './keyring';
import { readSealed } from './sealed-form';

export { hasSealed } from './sealed-form';

/**
 * **What the server sends of a workspace or a board, opened in the browser** (RFC 0001 §2, task 20.4): any answer (a board, a card's dialog, the archived
 * cards, the workspaces) is walked, and **every sealed value is opened where it is found**, with the key of the container it says it is for. Because the
 * form says its target (`sealed-form.ts`), one walk serves every answer, and no screen needs to know which of its fields were sealed.
 *
 * A value is opened only where it belongs: a row's own field, in an object with an `id` (`{ id, title }`), must be for that row and that column, so that
 * the server cannot pass one card's title off as another's. A name kept as a copy (an activity's `title`, a tile's `boardName`) opens as long as it is of a
 * container whose key is held, since it is bound to what it was written for. A value whose key this person does not hold, or that does not open, becomes
 * `WAITING`: a person sees that it is there and cannot be read yet, never ciphertext. Text that is not sealed is left as it is.
 */
export const WAITING = 'Waiting for its key';

/** The content columns, as a row's own keys. */
const OWN_FIELDS = new Set(['name', 'title', 'description', 'body']);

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
    // A row's own field (`{ id, title }`) must be that row's: the server cannot pass another card's title off as this one's. A name kept elsewhere (an
    // activity's `title`, a tile's `boardName`) is a copy of some row's, and opens as long as it is the container's.
    const own =
      where.row !== undefined && where.column !== undefined && OWN_FIELDS.has(where.column);
    const expected = own ? where : undefined;
    const ring = ringOf(read.target.scope, read.target.scopeId);
    if (!ring) {
      waiting += 1;
      return WAITING;
    }
    try {
      return await openContent(ring, text, expected);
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
