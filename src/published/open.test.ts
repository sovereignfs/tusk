import { sql } from 'drizzle-orm';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sealContent } from '../cipher/content';
import { type Keyring, newKeyring, nextEpoch } from '../cipher/keyring';
import { WAITING } from '../cipher/open-tree';
import { openSecret, publishSealed, wrapForPublication } from '../cipher/publication';
import type { ContentTarget } from '../cipher/sealed-form';
import type { Database } from '../db/client';
import { dbAll } from '../db/exec';
import { testTarget } from '../db/test-support';
import { openStoreBesideAuth } from '../sync/test-support';
import { applyOp } from '../workspaces/apply';
import { publicationOf, readPublished } from '../workspaces/published';
import { tablesOf } from '../workspaces/tables';
import { parseOp } from '../workspaces/validate';
import { openPublished } from './open';
import { PublishedPage } from './PublishedPage';

/**
 * **A sealed board, published, with real keys** (RFC 0001 §5, task 20.5): published as the Share dialog publishes it, read as the server reads it for
 * anyone, and opened as a visitor's browser opens it, with the secret after `#` and nothing else. The server's half runs on whichever database the leg
 * runs on; nothing passes between the halves but what a request would carry.
 */
const { leg } = testTarget();
let database: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ database, close } = await openStoreBesideAuth());
});
afterAll(async () => {
  await close();
});

const NOW = 1_800_000_000_000;
const ada = crypto.randomUUID();
const record = `rec_${'A'.repeat(40)}`;
const id = () => crypto.randomUUID();

async function run(value: Record<string, unknown>) {
  const parsed = parseOp({ opId: id(), ...value });
  if (!parsed.ok) throw new Error(parsed.reason);
  const result = await applyOp(database, ada, parsed.value, { now: NOW });
  if (result.status !== 'applied') throw new Error(`refused: ${result.code}`);
  return result;
}

const seal = (ring: Keyring, epoch: number, target: ContentTarget, text: string) =>
  sealContent(ring, epoch, target, text);

/** A sealed workspace and board, with a list and a card, sealed with real keys as the browser seals them. */
async function sealedBoard() {
  const ring = newKeyring();
  const workspaceRing = newKeyring();
  const w = id();
  const b = id();
  const list = id();
  const card = id();
  const at = (table: string, row: string, column: string): ContentTarget => ({
    scope: 'board',
    scopeId: b,
    table,
    row,
    column,
  });
  await run({
    op: 'workspace.create',
    id: w,
    name: await seal(
      workspaceRing,
      1,
      { scope: 'workspace', scopeId: w, table: 'workspace', row: w, column: 'name' },
      'Ours',
    ),
    key: { epoch: 1, record },
  });
  await run({
    op: 'board.create',
    id: b,
    workspaceId: w,
    name: await seal(ring, 1, at('board', b, 'name'), 'Launch'),
    color: '#16a34a',
    key: { epoch: 1, record },
    backlogId: list,
    backlogName: await seal(ring, 1, at('board_list', list, 'name'), 'Backlog'),
  });
  await run({
    op: 'card.create',
    id: card,
    listId: list,
    title: await seal(ring, 1, at('card', card, 'title'), 'Write the notes'),
    position: 'a0',
  });
  return { ring, b, list, at };
}

const titles = (board: { lists: readonly { cards: readonly { title: string }[] }[] }) =>
  board.lists.flatMap((each) => each.cards.map((card) => card.title));

describe(`a sealed board, published and opened (${leg})`, () => {
  it('opens for a visitor with the secret after # and for no one without it, and the server reads none of it', async () => {
    const { ring, b } = await sealedBoard();
    const made = await publishSealed(ring, b);
    const published = await run({
      op: 'board.publish',
      id: b,
      secret: made.sealedSecret,
      keyring: made.keyring,
    });
    const token = published.rows.publication?.token ?? '';
    const read = await readPublished(database, token);
    if (!read) throw new Error('not published');
    // What the server reads for anyone is sealed: no name, no title, no secret.
    for (const text of ['Launch', 'Backlog', 'Write the notes', made.secret])
      expect(JSON.stringify(read), text).not.toContain(text);
    // Before the page's script runs, it shows that something is there, never ciphertext.
    const html = renderToStaticMarkup(createElement(PublishedPage, { board: read, cardId: null }));
    expect(html).toContain(WAITING);
    expect(html).not.toContain('b1.');

    const opened = await openPublished(read, `#${made.secret}`);
    expect(opened.opened).toBe(true);
    expect(opened.board.name).toBe('Launch');
    expect(opened.board.lists.map((each) => each.name)).toEqual(['Backlog']);
    expect(titles(opened.board)).toEqual(['Write the notes']);

    // No secret, or another one: nothing opens, and it says so.
    for (const fragment of [
      '',
      '#',
      `#${(await publishSealed(ring, b)).secret}`,
      '#not-a-secret',
    ]) {
      const locked = await openPublished(read, fragment);
      expect(locked.opened, fragment).toBe(false);
      expect(locked.board.name, fragment).toBe(WAITING);
      expect(titles(locked.board), fragment).toEqual([WAITING]);
    }

    // Whoever administers it makes the address again from what the server keeps: the secret, opened with the board's key.
    const kept = await publicationOf(database, ada, b);
    expect(kept?.token).toBe(token);
    expect(await openSecret(ring, kept?.secret ?? '', b)).toBe(made.secret);
  });

  it('goes on opening with the same address after the board’s key moves on', async () => {
    const { ring, b, list, at } = await sealedBoard();
    const made = await publishSealed(ring, b);
    const token =
      (await run({ op: 'board.publish', id: b, secret: made.sealedSecret, keyring: made.keyring }))
        .rows.publication?.token ?? '';
    // Someone stopped reading it: as the background pass does, the new keyring is wrapped under the secret opened from the publication.
    await dbAll(
      database,
      sql`INSERT INTO ${tablesOf(database).contentKey} (scope, scope_id, account_id, epoch, record, created_at, updated_at)
          VALUES ('board', ${b}, ${'gone-account'}, 1, ${record}, ${NOW}, ${NOW}) RETURNING account_id`,
    );
    const next = nextEpoch(ring);
    const kept = await publicationOf(database, ada, b);
    const secret = await openSecret(ring, kept?.secret ?? '', b);
    await run({
      op: 'key.rotate',
      scope: 'board',
      scopeId: b,
      epoch: 2,
      record,
      publication: await wrapForPublication(next, secret, b),
    });
    // A card written under the new epoch.
    const card = id();
    await run({
      op: 'card.create',
      id: card,
      listId: list,
      title: await seal(next, 2, at('card', card, 'title'), 'After the move'),
      position: 'a1',
    });
    const read = await readPublished(database, token);
    if (!read) throw new Error('not published');
    const opened = await openPublished(read, `#${made.secret}`);
    expect(opened.opened).toBe(true);
    expect(titles(opened.board)).toEqual(['Write the notes', 'After the move']);
  });
});
