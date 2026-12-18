import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { takeSnapshot } from '../backup/snapshot';
import { type ContentTarget } from '../cipher/sealed-form';
import { sealContent } from '../cipher/content';
import {
  type KeyScope,
  type Keyring,
  newKeyring,
  unwrapKeyring,
  wrapKeyring,
} from '../cipher/keyring';
import type { Database } from '../db/client';
import { testTarget } from '../db/test-support';
import { openStoreBesideAuth } from '../sync/test-support';
import { applyOp } from '../workspaces/apply';
import { exportOwned } from '../workspaces/export';
import { importWorkspaces, sealedIn } from '../workspaces/import';
import { parseOp } from '../workspaces/validate';
import { envelope } from './format';
import { type FromRecord, openFile } from './open-file';
import { validateFile } from './validate';

/**
 * **An export and a backup of sealed workspaces, with real keys** (RFC 0001 §5, task 20.5): what the server makes is sealed, with the person's own record
 * of each keyring beside it; the browser opens it with their app key and nothing else, and then it is a plain file that imports as any other. A backup
 * restores with the key and not without it.
 */
const { leg } = testTarget();
let database: Database;
let close: () => Promise<void>;
/** The account's app key: one, as a real account has. */
let appKey: CryptoKey;
beforeAll(async () => {
  ({ database, close } = await openStoreBesideAuth());
  appKey = await newAppKey();
});
afterAll(async () => {
  await close();
});

const NOW = 1_800_000_000_000;
const ada = crypto.randomUUID();
const directory = { profiles: async () => new Map(), idOfEmail: async () => undefined };
const id = () => crypto.randomUUID();
const newAppKey = () =>
  crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

async function run(value: Record<string, unknown>) {
  const parsed = parseOp({ opId: id(), ...value });
  if (!parsed.ok) throw new Error(parsed.reason);
  const result = await applyOp(database, ada, parsed.value, { now: NOW });
  if (result.status !== 'applied') throw new Error(`refused: ${result.code}`);
}

/** As the browser opens a record with the person's app key (`ContentKeysProvider.fromRecord`). */
const fromRecordWith =
  (appKey: CryptoKey): FromRecord =>
  async (scope: KeyScope, scopeId: string, record: string) => {
    try {
      return await unwrapKeyring(record, appKey, { accountId: ada, scope, scopeId });
    } catch {
      return undefined;
    }
  };
const nothingHeld = () => undefined;

const WORDS = ['Garden', 'Spring planting', 'Order seeds', 'Ask about the frost', 'Tomatoes'];

/** A sealed workspace with a sealed board, a list, a card with a checklist item and a comment, and a label, sealed with real keys. */
async function sealedWorkspace(appKey: CryptoKey) {
  const w = id();
  const b = id();
  const list = id();
  const card = id();
  const item = id();
  const comment = id();
  const label = id();
  const workspaceRing = newKeyring();
  const ring: Keyring = newKeyring();
  const at = (table: string, row: string, column: string): ContentTarget => ({
    scope: 'board',
    scopeId: b,
    table,
    row,
    column,
  });
  const record = (scope: KeyScope, scopeId: string, keys: Keyring) =>
    wrapKeyring(keys, appKey, { accountId: ada, scope, scopeId });
  await run({
    op: 'workspace.create',
    id: w,
    name: await sealContent(
      workspaceRing,
      1,
      { scope: 'workspace', scopeId: w, table: 'workspace', row: w, column: 'name' },
      'Garden',
    ),
    key: { epoch: 1, record: await record('workspace', w, workspaceRing) },
  });
  await run({
    op: 'board.create',
    id: b,
    workspaceId: w,
    name: await sealContent(ring, 1, at('board', b, 'name'), 'Spring planting'),
    color: '#16a34a',
    key: { epoch: 1, record: await record('board', b, ring) },
    backlogId: list,
    backlogName: await sealContent(ring, 1, at('board_list', list, 'name'), 'Backlog'),
  });
  await run({
    op: 'card.create',
    id: card,
    listId: list,
    title: await sealContent(ring, 1, at('card', card, 'title'), 'Order seeds'),
    position: 'a0',
  });
  await run({
    op: 'item.add',
    id: item,
    cardId: card,
    title: await sealContent(ring, 1, at('checklist_item', item, 'title'), 'Tomatoes'),
    position: 'a0',
  });
  await run({
    op: 'comment.add',
    id: comment,
    cardId: card,
    body: await sealContent(ring, 1, at('comment', comment, 'body'), 'Ask about the frost'),
  });
  await run({
    op: 'label.create',
    id: label,
    boardId: b,
    name: await sealContent(ring, 1, at('label', label, 'name'), 'Seeds'),
    color: '#dc2626',
  });
  return { w, b };
}

describe(`sealed workspaces exported, backed up and restored (${leg})`, () => {
  it('are exported sealed with the person’s records, and opened in the browser into a plain file that imports', async () => {
    await sealedWorkspace(appKey);
    const server = await exportOwned(database, directory, ada);
    const text = JSON.stringify(server);
    for (const word of WORDS) expect(text, word).not.toContain(word);
    expect(server[0]?.keyRecord).toBeTruthy();
    expect(server[0]?.boards[0]?.keyRecord).toBeTruthy();

    const opened = await openFile(server, nothingHeld, fromRecordWith(appKey));
    if (!opened.ok) throw new Error('not opened');
    const plain = JSON.stringify(opened.value);
    for (const word of WORDS) expect(plain, word).toContain(word);
    expect(plain).not.toContain('keyRecord');
    expect(plain).not.toMatch(/b1\.[0-9]+\.(workspace|board)\./);

    // The opened file is one like any other: it reads, and it imports.
    const file = validateFile(
      JSON.stringify(envelope('everything', { workspaces: opened.value }, new Date(NOW))),
    );
    if (!file.ok) throw new Error(file.error);
    expect(sealedIn(file.file)).toBe(false);
    const imported = await importWorkspaces(
      database,
      directory,
      ada,
      file.file.workspaces ?? [],
      NOW,
    );
    expect(imported).toMatchObject({ ok: true, imported: { workspaces: 1, boards: 1, cards: 1 } });
  });

  it('back up as ciphertext with the records, and restore with the key and not without it', async () => {
    const { w } = await sealedWorkspace(appKey);
    const snapshot = await takeSnapshot(database, directory, ada, new Date(NOW));
    // This workspace's part: the account also owns the plain copy the test before imported.
    const part = snapshot.file.workspaces?.find((each) => each.id === w);
    const text = JSON.stringify(part);
    for (const word of WORDS) expect(text, word).not.toContain(word);
    expect(part?.keyRecord).toBeTruthy();
    // The server refuses to import it as it is.
    expect(sealedIn(snapshot.file)).toBe(true);

    // With the person's key, even with nothing held on the device (the workspace may be gone): every word is back.
    const restored = await openFile(snapshot.file, nothingHeld, fromRecordWith(appKey));
    if (!restored.ok) throw new Error('not restored');
    const plain = JSON.stringify(restored.value);
    for (const word of WORDS) expect(plain, word).toContain(word);
    expect(sealedIn(restored.value)).toBe(false);

    // With another key, or none: not restored, and nothing half-opened is made.
    const otherKey = await newAppKey();
    expect((await openFile(snapshot.file, nothingHeld, fromRecordWith(otherKey))).ok).toBe(false);
    expect((await openFile(snapshot.file, nothingHeld, async () => undefined)).ok).toBe(false);
  });

  it('leaves a file with nothing sealed in it as it is, without records', async () => {
    const file = {
      workspaces: [{ id: id(), name: 'Plain', keyRecord: 'x'.repeat(40), boards: [] }],
    };
    const opened = await openFile(file, nothingHeld, async () => undefined);
    expect(opened).toEqual({
      ok: true,
      value: { workspaces: [{ ...file.workspaces[0], keyRecord: undefined }] },
    });
  });
});
