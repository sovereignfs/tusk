import { type RingOf, hasSealed, openTree } from '../cipher/open-tree';
import type { KeyScope, Keyring } from '../cipher/keyring';

/**
 * **An export or a backup opened in the browser** (RFC 0001 §5, task 20.5). What the server makes of a sealed workspace or board is sealed, with the
 * exporter's own record of its keyring beside it (`keyRecord`). Before a file is saved, and before a backup is imported, every sealed value in it is opened
 * where it is found (`openTree`), with the keyring this person holds, or else the one in the file's record, opened with their app key. **A file in a
 * person's hands is plain, and holds no record.** A file with anything that does not open is not made: it would say less than it seems to.
 */
export type FromRecord = (
  scope: KeyScope,
  scopeId: string,
  record: string,
) => Promise<Keyring | undefined>;

export type Opened<T> = { ok: true; value: T } | { ok: false };

const at = (scope: KeyScope, scopeId: string) => `${scope}:${scopeId}`;

/** Each container with a record in `value`: a workspace has `boards`, a board `lists`. */
function recordsIn(value: unknown): { scope: KeyScope; scopeId: string; record: string }[] {
  const found: { scope: KeyScope; scopeId: string; record: string }[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    if (typeof o.keyRecord === 'string' && typeof o.id === 'string') {
      const scope: KeyScope | undefined = Array.isArray(o.boards)
        ? 'workspace'
        : Array.isArray(o.lists)
          ? 'board'
          : undefined;
      if (scope) found.push({ scope, scopeId: o.id, record: o.keyRecord });
    }
    Object.values(o).forEach(walk);
  };
  walk(value);
  return found;
}

/** `value` with no `keyRecord` anywhere in it. */
function withoutRecords<T>(value: T): T {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (node === null || typeof node !== 'object') return node;
    return Object.fromEntries(
      Object.entries(node as Record<string, unknown>)
        .filter(([key]) => key !== 'keyRecord')
        .map(([key, each]) => [key, walk(each)]),
    );
  };
  return walk(value) as T;
}

export async function openFile<T>(
  value: T,
  ringOf: RingOf,
  fromRecord: FromRecord,
): Promise<Opened<T>> {
  if (!hasSealed(value)) return { ok: true, value: withoutRecords(value) };
  const rings = new Map<string, Keyring>();
  for (const each of recordsIn(value)) {
    const ring =
      ringOf(each.scope, each.scopeId) ?? (await fromRecord(each.scope, each.scopeId, each.record));
    if (ring) rings.set(at(each.scope, each.scopeId), ring);
  }
  const opened = await openTree(
    value,
    (scope, scopeId) => rings.get(at(scope, scopeId)) ?? ringOf(scope, scopeId),
  );
  if (opened.waiting > 0) return { ok: false };
  return { ok: true, value: withoutRecords(opened.value) };
}
