import 'fake-indexeddb/auto';
import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type TwoAccounts, twoAccounts } from '../access/two-accounts';
import { sealContent } from '../cipher/content';
import { type KeyScope, type Keyring, newKeyring, wrapKeyring } from '../cipher/keyring';
import { publishSealed } from '../cipher/publication';
import type { ContentTarget } from '../cipher/sealed-form';
import { sealFromStart, testKeys } from '../cipher/test-keys';
import { type Database, openDatabase } from '../db/client';
import { dbAll } from '../db/exec';
import { testTarget } from '../db/test-support';
import { DeskCipher } from '../local/seal';
import { type Harness, harness, settleAll } from '../sync/sim-support';
import { card, check, list, mutation, openStoreBesideAuth } from '../sync/test-support';
import { applyOp } from '../workspaces/apply';
import { parseOp } from '../workspaces/validate';

/**
 * **The marker test** (RFC 0001 rollout step 8, task 20.8; Sovereign's `encrypting-an-app.md`): every piece of content a person writes carries a random
 * marker, written as the browser writes it, sealed with real keys; then every row of every table, in the app's store and in the auth store, is searched
 * for the marker in plain text, in hex and in base64. Finding none is the test. Tusk stores no files, so the database is all there is to search.
 *
 * What is not content is outside it by design and holds no marker here: a card's dates, colours, positions, who is a member, and a person's name and
 * address, which the auth store keeps as they are until task 20.7.
 */
const { leg } = testTarget();
const NOW = 1_800_000_000_000;
const MARKER = `Mk${randomBytes(9).toString('hex')}`;
const id = () => crypto.randomUUID();

let people: TwoAccounts;
let database: Database;
let authStore: Database;
let close: () => Promise<void>;
let devices: Harness;
beforeAll(async () => {
  people = await twoAccounts();
  ({ database, close } = await openStoreBesideAuth());
  authStore = await openDatabase(testTarget().config, 'auth');
  devices = harness(database);
});
afterAll(async () => {
  await devices.dispose();
  await authStore.close();
  await close();
  await people.close();
});

/** The marker as it would show if anything held it unsealed: as text, as hex, and as base64 (and base64url) at each of the three alignments. */
export function formsOf(marker: string): string[] {
  const bytes = Buffer.from(marker, 'utf8');
  const forms = [marker.toLowerCase(), bytes.toString('hex')];
  for (const pad of [0, 1, 2]) {
    const encoded = Buffer.concat([Buffer.alloc(pad, 0x20), bytes]).toString('base64');
    // Only the characters that the marker's bytes alone decide: a group of four with a byte from before or after it is left out.
    const own = encoded.slice(pad === 0 ? 0 : 4, Math.floor((pad + bytes.length) / 3) * 4);
    forms.push(own, own.replace(/\+/g, '-').replace(/\//g, '_'));
  }
  return forms;
}

/** A value as the search reads it: text as it is, bytes as text, hex and base64, and anything else as its string. */
function readable(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
    const bytes = Buffer.from(value instanceof ArrayBuffer ? new Uint8Array(value) : value);
    return [bytes.toString('utf8'), bytes.toString('hex'), bytes.toString('base64')].join(' ');
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

async function tablesOf(store: Database): Promise<string[]> {
  const rows =
    store.dialect === 'postgres'
      ? await dbAll<{ name: string }>(
          store,
          sql`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`,
        )
      : await dbAll<{ name: string }>(
          store,
          sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
        );
  return rows.map((row) => row.name).sort();
}

/** Every place in a store that holds the marker in any of its forms: `table.column`, one each. */
async function findIn(store: Database, marker: string): Promise<{ found: string[]; rows: number }> {
  const forms = formsOf(marker);
  const found = new Set<string>();
  let rows = 0;
  for (const table of await tablesOf(store)) {
    // A table's name comes from the store's own catalogue, never from a request.
    const all = await dbAll<Record<string, unknown>>(store, sql.raw(`SELECT * FROM "${table}"`));
    rows += all.length;
    for (const row of all)
      for (const [column, value] of Object.entries(row)) {
        const text = readable(value);
        if (forms.some((form) => text.includes(form) || text.toLowerCase().includes(form)))
          found.add(`${table}.${column}`);
      }
  }
  return { found: [...found].sort(), rows };
}

/** Both stores: on PostgreSQL they are one database and one schema, so its tables are searched once; on sqld and a file each store is its own. */
const findEverywhere = async (marker: string) => {
  const app = await findIn(database, marker);
  if (database.dialect === 'postgres') return app;
  const auth = await findIn(authStore, marker);
  return { found: [...app.found, ...auth.found], rows: app.rows + auth.rows };
};

async function run(accountId: string, value: Record<string, unknown>) {
  const parsed = parseOp({ opId: id(), ...value });
  if (!parsed.ok) throw new Error(parsed.reason);
  const result = await applyOp(database, accountId, parsed.value, {
    now: NOW,
    directory: {
      idOfEmail: async (email) =>
        email === people.grace.email
          ? people.grace.id
          : email === people.ada.email
            ? people.ada.id
            : undefined,
    },
  });
  if (result.status !== 'applied') throw new Error(`${String(value.op)} refused: ${result.code}`);
  return result;
}

/** A Desk written on a device whose Desk is sealed: a list, a card with a description, and a checklist item, each with the marker. */
async function writeDesk(owner: string) {
  const keys = await testKeys(owner);
  await sealFromStart(database, owner, keys);
  const device = await devices.device(owner, { plain: 'refuse' });
  device.client.setCipher(new DeskCipher(keys.deskKey));
  const home = list({ title: `Groceries ${MARKER}` });
  const errand = card(home.id, {
    fields: {
      title: { v: `Buy bread ${MARKER}` },
      description: { v: `From the bakery ${MARKER}` },
    },
  });
  await device.client.commit(
    mutation(home, errand, check(errand.id, { fields: { title: { v: `Rye ${MARKER}` } } })),
  );
  // The title changed again, as a person edits it: the old value must not stay behind anywhere.
  await device.client.commit(
    mutation({ ...errand, fields: { title: { v: `Buy two loaves ${MARKER}` } } }),
  );
  await settleAll([device]);
}

/**
 * A sealed workspace as Ada makes it in the browser and Grace joins it: a board with lists, a card renamed and described, a checklist item, a
 * comment edited, a label, Grace added and assigned (activity and a notice), and the board published.
 */
async function writeWorkspace(ada: string) {
  const w = id();
  const b = id();
  const backlog = id();
  const doing = id();
  const task = id();
  const item = id();
  const comment = id();
  const label = id();
  const workspaceRing: Keyring = newKeyring();
  const ring: Keyring = newKeyring();
  const at = (table: string, row: string, column: string): ContentTarget => ({
    scope: 'board',
    scopeId: b,
    table,
    row,
    column,
  });
  const sealed = (table: string, row: string, column: string, text: string) =>
    sealContent(ring, 1, at(table, row, column), `${text} ${MARKER}`);
  const record = (scope: KeyScope, scopeId: string, keys: Keyring) =>
    wrapKeyring(keys, appKey, { accountId: ada, scope, scopeId });

  await run(ada, {
    op: 'workspace.create',
    id: w,
    name: await sealContent(
      workspaceRing,
      1,
      { scope: 'workspace', scopeId: w, table: 'workspace', row: w, column: 'name' },
      `Garden ${MARKER}`,
    ),
    key: { epoch: 1, record: await record('workspace', w, workspaceRing) },
  });
  await run(ada, {
    op: 'board.create',
    id: b,
    workspaceId: w,
    name: await sealed('board', b, 'name', 'Spring planting'),
    color: '#16a34a',
    key: { epoch: 1, record: await record('board', b, ring) },
    backlogId: backlog,
    backlogName: await sealed('board_list', backlog, 'name', 'Backlog'),
  });
  // Every operation that writes content, renamed and described again after it is made (sealed-args.ts).
  await run(ada, {
    op: 'workspace.rename',
    id: w,
    name: await sealContent(
      workspaceRing,
      1,
      { scope: 'workspace', scopeId: w, table: 'workspace', row: w, column: 'name' },
      `The garden ${MARKER}`,
    ),
  });
  await run(ada, {
    op: 'board.update',
    id: b,
    name: await sealed('board', b, 'name', 'Spring planting, again'),
    color: '#16a34a',
    description: await sealed('board', b, 'description', 'What goes in when'),
  });
  await run(ada, {
    op: 'list.create',
    id: doing,
    boardId: b,
    name: await sealed('board_list', doing, 'name', 'Doing'),
    position: 'a1',
  });
  await run(ada, {
    op: 'list.rename',
    id: doing,
    name: await sealed('board_list', doing, 'name', 'In the ground'),
  });
  await run(ada, {
    op: 'card.create',
    id: task,
    listId: backlog,
    title: await sealed('card', task, 'title', 'Order seeds'),
    position: 'a0',
  });
  await run(ada, {
    op: 'card.rename',
    id: task,
    title: await sealed('card', task, 'title', 'Order the seeds'),
  });
  await run(ada, {
    op: 'card.describe',
    id: task,
    description: await sealed('card', task, 'description', 'Heirloom ones'),
  });
  await run(ada, {
    op: 'item.add',
    id: item,
    cardId: task,
    title: await sealed('checklist_item', item, 'title', 'Tomatoes'),
    position: 'a0',
  });
  await run(ada, {
    op: 'comment.add',
    id: comment,
    cardId: task,
    body: await sealed('comment', comment, 'body', 'Ask about the frost'),
  });
  await run(ada, {
    op: 'comment.edit',
    id: comment,
    body: await sealed('comment', comment, 'body', 'Ask about the late frost'),
  });
  await run(ada, {
    op: 'label.create',
    id: label,
    boardId: b,
    name: await sealed('label', label, 'name', 'Seeds'),
    color: '#dc2626',
  });
  await run(ada, {
    op: 'label.update',
    id: label,
    name: await sealed('label', label, 'name', 'Seed packets'),
    color: '#dc2626',
  });
  await run(ada, {
    op: 'item.rename',
    id: item,
    title: await sealed('checklist_item', item, 'title', 'Cherry tomatoes'),
  });
  await run(ada, { op: 'card.addLabel', cardId: task, labelId: label });
  await run(ada, { op: 'card.move', id: task, listId: doing, position: 'a0' });
  await run(ada, { op: 'member.add', workspaceId: w, email: people.grace.email });
  await run(ada, { op: 'boardMember.add', boardId: b, accountId: people.grace.id });
  await run(ada, { op: 'card.assign', cardId: task, accountId: people.grace.id });
  const published = await publishSealed(ring, b);
  await run(ada, {
    op: 'board.publish',
    id: b,
    secret: published.sealedSecret,
    keyring: published.keyring,
  });
  return { published };
}

let appKey: CryptoKey;

describe(`the marker test: the server holds nothing a person wrote, in any form (${leg})`, () => {
  it('finds the marker nowhere in either store after a sealed Desk and a sealed workspace are written and shared', async () => {
    appKey = (await testKeys(people.ada.id)).appKey;
    await writeDesk(people.ada.id);
    const { published } = await writeWorkspace(people.ada.id);

    const { found, rows } = await findEverywhere(MARKER);
    // The search read the stores the writing filled: an empty search would pass for nothing.
    expect(rows).toBeGreaterThan(30);
    expect(found).toEqual([]);
    // The secret of the published address is the visitor's key, and is not on the server either.
    expect((await findEverywhere(published.secret)).found).toEqual([]);
  });

  it('finds a marker that is written in the clear, and in hex and base64, so that finding none means something', async () => {
    const plain = `Mk${randomBytes(9).toString('hex')}`;
    // A workspace with no key of its own is stored as it is written: the search must find it.
    await run(people.grace.id, { op: 'workspace.create', id: id(), name: `Plain ${plain}` });
    expect(await findEverywhere(plain)).toMatchObject({ found: ['workspace.name'] });

    const other = `Mk${randomBytes(9).toString('hex')}`;
    for (const prefix of ['', 'a', 'ab']) {
      const text = Buffer.from(`${prefix}${other}tail`);
      for (const encoded of [
        text.toString('hex'),
        text.toString('base64'),
        text.toString('base64url'),
      ])
        expect(
          formsOf(other).some((form) => encoded.includes(form)),
          `${prefix || 'no prefix'} ${encoded}`,
        ).toBe(true);
    }
  });
});
