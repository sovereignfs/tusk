import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../db/client';
import { dbAll, dbGet } from '../db/exec';
import { testTarget } from '../db/test-support';
import { openStoreBesideAuth } from '../sync/test-support';
import { applyOp } from './apply';
import { activityOfCard } from './activity-reads';
import { carriedFor } from './carry';
import { openText } from './content';
import type { OpResult } from './format';
import { SEALED_ARGS } from './sealed-args';
import { tablesOf } from './tables';
import { sealedFor } from './testing/sealed';
import { parseOp, sealedLimit } from './validate';

/**
 * Content written to a sealed workspace or board (RFC 0001 §4, task 20.4, slice (b)), on every form of the database: the server cannot read it, so it holds
 * it to its form, sealed for the very container, table, row and column it is written to, under the container's current epoch; and it takes no sealed
 * value into a container that is not sealed. The values here have the form and no real ciphertext, which is all the server ever sees of one.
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

async function run(value: Record<string, unknown>): Promise<OpResult> {
  const parsed = parseOp({ opId: crypto.randomUUID(), ...value });
  if (!parsed.ok) throw new Error(parsed.reason);
  return applyOp(database, ada, parsed.value, { now: NOW });
}
const refusal = (result: OpResult) => (result.status === 'refused' ? result.code : 'applied');

/** A sealed workspace with a sealed board on it, and a list and a card on the board, all made as the browser makes them. */
async function sealedBoard() {
  const w = id();
  const b = id();
  const backlog = id();
  const card = id();
  expect(
    refusal(
      await run({
        op: 'workspace.create',
        id: w,
        name: sealedFor('workspace', w, 'workspace', w, 'name'),
        key: { epoch: 1, record },
      }),
    ),
  ).toBe('applied');
  expect(
    refusal(
      await run({
        op: 'board.create',
        id: b,
        workspaceId: w,
        name: sealedFor('board', b, 'board', b, 'name'),
        color: '#16a34a',
        key: { epoch: 1, record },
        backlogId: backlog,
        backlogName: sealedFor('board', b, 'board_list', backlog, 'name'),
      }),
    ),
  ).toBe('applied');
  expect(
    refusal(
      await run({
        op: 'card.create',
        id: card,
        listId: backlog,
        title: sealedFor('board', b, 'card', card, 'title'),
        position: 'a0',
      }),
    ),
  ).toBe('applied');
  return { w, b, backlog, card };
}

describe(`content written to a sealed board (${leg})`, () => {
  it('is kept as it was sent, every kind of it, and a sealed name confirms a deletion', async () => {
    const { w, b, backlog, card } = await sealedBoard();
    const { card: cards, boardList } = tablesOf(database);
    const stored = await dbGet<{ title: string }>(
      database,
      sql`SELECT title FROM ${cards} WHERE id = ${card}`,
    );
    // Under the operator key it is sealed again for the server's own key, and opens to what was sent.
    expect(openText('card', card, 'title', stored?.title ?? '')).toBe(
      sealedFor('board', b, 'card', card, 'title'),
    );
    const list = await dbGet<{ name: string }>(
      database,
      sql`SELECT name FROM ${boardList} WHERE id = ${backlog}`,
    );
    expect(openText('board_list', backlog, 'name', list?.name ?? '')).toBe(
      sealedFor('board', b, 'board_list', backlog, 'name'),
    );

    const [item, comment, label, list2] = [id(), id(), id(), id()];
    for (const each of [
      { op: 'card.rename', id: card, title: sealedFor('board', b, 'card', card, 'title') },
      {
        op: 'card.describe',
        id: card,
        description: sealedFor('board', b, 'card', card, 'description'),
      },
      // No description is no content: it is cleared as it always was.
      { op: 'card.describe', id: card, description: '' },
      {
        op: 'item.add',
        id: item,
        cardId: card,
        title: sealedFor('board', b, 'checklist_item', item, 'title'),
        position: 'a0',
      },
      {
        op: 'item.rename',
        id: item,
        title: sealedFor('board', b, 'checklist_item', item, 'title'),
      },
      {
        op: 'comment.add',
        id: comment,
        cardId: card,
        body: sealedFor('board', b, 'comment', comment, 'body'),
      },
      { op: 'comment.edit', id: comment, body: sealedFor('board', b, 'comment', comment, 'body') },
      {
        op: 'label.create',
        id: label,
        boardId: b,
        name: sealedFor('board', b, 'label', label, 'name'),
        color: '#dc2626',
      },
      {
        op: 'list.create',
        id: list2,
        boardId: b,
        name: sealedFor('board', b, 'board_list', list2, 'name'),
        position: 'a1',
      },
      { op: 'list.rename', id: list2, name: sealedFor('board', b, 'board_list', list2, 'name') },
      {
        op: 'board.update',
        id: b,
        name: sealedFor('board', b, 'board', b, 'name'),
        color: '#2563eb',
        description: sealedFor('board', b, 'board', b, 'description'),
      },
      { op: 'workspace.rename', id: w, name: sealedFor('workspace', w, 'workspace', w, 'name') },
      { op: 'board.delete', id: b, name: sealedFor('board', b, 'board', b, 'name') },
      { op: 'workspace.delete', id: w, name: sealedFor('workspace', w, 'workspace', w, 'name') },
    ])
      expect(refusal(await run(each)), each.op).toBe('applied');
  });

  it('refuses plain text, a value sealed for another row, column, table or board, and a board with no first list of its own', async () => {
    const { b, card } = await sealedBoard();
    const other = await sealedBoard();
    for (const title of [
      'Plain text',
      sealedFor('board', b, 'card', id(), 'title'),
      sealedFor('board', b, 'card', card, 'description'),
      sealedFor('board', b, 'comment', card, 'title'),
      sealedFor('board', other.b, 'card', card, 'title'),
      sealedFor('workspace', b, 'card', card, 'title'),
    ])
      expect(refusal(await run({ op: 'card.rename', id: card, title })), title).toBe('invalid');
    // A new card, sealed for the board of another list than the one it goes in.
    const fresh = id();
    expect(
      refusal(
        await run({
          op: 'card.create',
          id: fresh,
          listId: other.backlog,
          title: sealedFor('board', b, 'card', fresh, 'title'),
          position: 'a1',
        }),
      ),
    ).toBe('invalid');
    // A sealed board that leaves its first list for the server to name in plain text.
    const bare = id();
    const parsed = parseOp({
      opId: crypto.randomUUID(),
      op: 'board.create',
      id: bare,
      workspaceId: other.w,
      name: sealedFor('board', bare, 'board', bare, 'name'),
      color: '#16a34a',
      key: { epoch: 1, record },
    });
    expect(parsed.ok && refusal(await applyOp(database, ada, parsed.value, { now: NOW }))).toBe(
      'invalid',
    );
  });

  it('tells someone who cannot see the board nothing: plain text or a sealed value from them is not found, as anything of theirs there is', async () => {
    const { w, b, backlog, card } = await sealedBoard();
    const stranger = crypto.randomUUID();
    const as = async (who: string, value: Record<string, unknown>) => {
      const parsed = parseOp({ opId: crypto.randomUUID(), ...value });
      if (!parsed.ok) throw new Error(parsed.reason);
      return refusal(await applyOp(database, who, parsed.value, { now: NOW }));
    };
    // Each kind of container: a workspace's own row, a board's own row, a row on a board, and a new row on a board.
    for (const op of [
      { op: 'workspace.rename', id: w, name: 'Plain' },
      { op: 'board.update', id: b, name: 'Plain', color: '#16a34a', description: '' },
      { op: 'card.rename', id: card, title: 'Plain' },
      { op: 'list.create', id: id(), boardId: b, name: 'Plain', position: 'a5' },
      { op: 'card.create', id: id(), listId: backlog, title: 'Plain', position: 'a1' },
    ])
      expect(await as(stranger, op), op.op).toBe('not_found');
    // The same, from its owner, is refused for its form.
    expect(await as(ada, { op: 'card.rename', id: card, title: 'Plain' })).toBe('invalid');
  });

  it('answers stale to a value sealed under an epoch that is no longer the latest', async () => {
    const { b, card } = await sealedBoard();
    await dbAll(
      database,
      sql`UPDATE ${tablesOf(database).board} SET key_epoch = 2 WHERE id = ${b} RETURNING id`,
    );
    expect(
      refusal(
        await run({
          op: 'card.rename',
          id: card,
          title: sealedFor('board', b, 'card', card, 'title', 1),
        }),
      ),
    ).toBe('stale');
    expect(
      refusal(
        await run({
          op: 'card.rename',
          id: card,
          title: sealedFor('board', b, 'card', card, 'title', 2),
        }),
      ),
    ).toBe('applied');
  });
});

describe(`activity of a sealed board (${leg})`, () => {
  it('gives the browser what the row kept, to say in words, and says it itself only of what is not sealed', async () => {
    const { card, b } = await sealedBoard();
    const directory = { profiles: async () => new Map() };
    const page = await activityOfCard(database, directory, ada, card);
    const created = page?.activity.find((each) => each.kind === 'card.created');
    expect(created?.details?.title).toBe(sealedFor('board', b, 'card', card, 'title'));
    // The server's own sentence is never shown for it; the browser makes one from the opened details.
    expect(created?.details).toBeDefined();

    const w = id();
    const plain = id();
    await run({ op: 'workspace.create', id: w, name: 'Plain' });
    await run({
      op: 'board.create',
      id: plain,
      workspaceId: w,
      name: 'Plain board',
      color: '#16a34a',
    });
    const list = await dbGet<{ id: string }>(
      database,
      sql`SELECT id FROM ${tablesOf(database).boardList} WHERE board_id = ${plain}`,
    );
    const plainCard = id();
    await run({
      op: 'card.create',
      id: plainCard,
      listId: list?.id,
      title: 'Plain card',
      position: 'a0',
    });
    const plainPage = await activityOfCard(database, directory, ada, plainCard);
    const plainRow = plainPage?.activity.find((each) => each.kind === 'card.created');
    expect(plainRow?.text).toContain('Plain card');
    expect(plainRow?.details).toBeUndefined();
  });
});

describe(`a card carried between boards (${leg})`, () => {
  /** A second board in the same workspace: sealed (with its key) or not. */
  async function boardBeside(w: string, sealed: boolean) {
    const b = id();
    const backlog = id();
    expect(
      refusal(
        await run({
          op: 'board.create',
          id: b,
          workspaceId: w,
          name: sealed ? sealedFor('board', b, 'board', b, 'name') : 'Plain board',
          color: '#16a34a',
          backlogId: backlog,
          backlogName: sealed ? sealedFor('board', b, 'board_list', backlog, 'name') : 'Backlog',
          ...(sealed ? { key: { epoch: 1, record } } : {}),
        }),
      ),
    ).toBe('applied');
    return { b, backlog };
  }
  const carried = async (card: string) =>
    (await carriedFor(database, ada, card))?.rows.map((each) => `${each.table}.${each.column}`);
  const mark = async (card: string) =>
    (
      await dbGet<{ at: number | string | null }>(
        database,
        sql`SELECT carried_at AS at FROM ${tablesOf(database).card} WHERE id = ${card}`,
      )
    )?.at ?? null;

  it('keeps its content as it was until an editor seals it anew for where it is, and takes nothing else', async () => {
    const from = await sealedBoard();
    const to = await boardBeside(from.w, true);
    const item = id();
    const comment = id();
    expect(
      refusal(
        await run({
          op: 'item.add',
          id: item,
          cardId: from.card,
          title: sealedFor('board', from.b, 'checklist_item', item, 'title'),
          position: 'a0',
        }),
      ),
    ).toBe('applied');
    expect(
      refusal(
        await run({
          op: 'comment.add',
          id: comment,
          cardId: from.card,
          body: sealedFor('board', from.b, 'comment', comment, 'body'),
        }),
      ),
    ).toBe('applied');
    const move = {
      op: 'card.moveToBoard',
      id: from.card,
      boardId: to.b,
      listId: to.backlog,
      position: 'a1',
    };
    // To a sealed board, the labels it has there are the browser's to name; a label of another board is not one of them.
    expect(refusal(await run(move))).toBe('invalid');
    const theirs = id();
    await run({
      op: 'label.create',
      id: theirs,
      boardId: from.b,
      name: sealedFor('board', from.b, 'label', theirs, 'name'),
      color: '#16a34a',
    });
    expect(refusal(await run({ ...move, labelIds: [theirs] }))).toBe('not_found');
    const there = id();
    await run({
      op: 'label.create',
      id: there,
      boardId: to.b,
      name: sealedFor('board', to.b, 'label', there, 'name'),
      color: '#16a34a',
    });
    expect(refusal(await run({ ...move, labelIds: [there] }))).toBe('applied');
    expect(await carried(from.card)).toEqual([
      'card.title',
      'checklist_item.title',
      'comment.body',
    ]);
    expect(await mark(from.card)).not.toBeNull();

    const reseal = (rows: { table: string; id: string; column: string; value: string }[]) =>
      run({ op: 'card.reseal', id: from.card, rows });
    // Sealed for the board it came from, or under an epoch the board is not at: refused.
    expect(
      refusal(
        await reseal([
          {
            table: 'card',
            id: from.card,
            column: 'title',
            value: sealedFor('board', from.b, 'card', from.card, 'title'),
          },
        ]),
      ),
    ).toBe('invalid');
    expect(
      refusal(
        await reseal([
          {
            table: 'card',
            id: from.card,
            column: 'title',
            value: sealedFor('board', to.b, 'card', from.card, 'title', 2),
          },
        ]),
      ),
    ).toBe('stale');
    // Plain text, on a sealed board: refused.
    expect(
      refusal(await reseal([{ table: 'card', id: from.card, column: 'title', value: 'Plain' }])),
    ).toBe('invalid');
    expect(
      refusal(
        await reseal([
          {
            table: 'card',
            id: from.card,
            column: 'title',
            value: sealedFor('board', to.b, 'card', from.card, 'title'),
          },
          {
            table: 'checklist_item',
            id: item,
            column: 'title',
            value: sealedFor('board', to.b, 'checklist_item', item, 'title'),
          },
        ]),
      ),
    ).toBe('applied');
    expect(await carried(from.card)).toEqual(['comment.body']);
    expect(await mark(from.card)).not.toBeNull();
    expect(
      refusal(
        await reseal([
          {
            table: 'comment',
            id: comment,
            column: 'body',
            value: sealedFor('board', to.b, 'comment', comment, 'body'),
          },
        ]),
      ),
    ).toBe('applied');
    expect(await carried(from.card)).toEqual([]);
    expect(await mark(from.card)).toBeNull();
    // Nothing is left: what is in place is not taken again.
    expect(
      refusal(
        await reseal([
          {
            table: 'card',
            id: from.card,
            column: 'title',
            value: sealedFor('board', to.b, 'card', from.card, 'title'),
          },
        ]),
      ),
    ).toBe('not_found');
    const labels = await dbAll<{ label: string }>(
      database,
      sql`SELECT label_id AS label FROM ${tablesOf(database).cardLabel} WHERE card_id = ${from.card}`,
    );
    expect(labels.map((each) => each.label)).toEqual([there]);

    // A copy holds what was sealed for the card it was copied from, until it is sealed for its own rows.
    const copy = id();
    expect(refusal(await run({ op: 'card.clone', id: from.card, newId: copy }))).toBe('applied');
    expect(await carried(copy)).toEqual(['card.title', 'checklist_item.title']);
    const [copiedItem] =
      (await carriedFor(database, ada, copy))?.rows.filter(
        (each) => each.table === 'checklist_item',
      ) ?? [];
    expect(
      refusal(
        await run({
          op: 'card.reseal',
          id: copy,
          rows: [
            {
              table: 'card',
              id: copy,
              column: 'title',
              value: sealedFor('board', to.b, 'card', copy, 'title'),
            },
            {
              table: 'checklist_item',
              id: copiedItem?.id,
              column: 'title',
              value: sealedFor('board', to.b, 'checklist_item', copiedItem?.id ?? '', 'title'),
            },
          ],
        }),
      ),
    ).toBe('applied');
    expect(await mark(copy)).toBeNull();
  });

  it('goes between a sealed board and a plain one in the form of where it lands', async () => {
    const sealed = await sealedBoard();
    const plain = await boardBeside(sealed.w, false);
    // Sealed, to a plain board: sealed values there are taken back to plain text.
    expect(
      refusal(
        await run({
          op: 'card.moveToBoard',
          id: sealed.card,
          boardId: plain.b,
          listId: plain.backlog,
          position: 'a1',
          labelIds: [],
        }),
      ),
    ).toBe('applied');
    expect(await carried(sealed.card)).toEqual(['card.title']);
    expect(
      refusal(
        await run({
          op: 'card.reseal',
          id: sealed.card,
          rows: [
            {
              table: 'card',
              id: sealed.card,
              column: 'title',
              value: sealedFor('board', plain.b, 'card', sealed.card, 'title'),
            },
          ],
        }),
      ),
    ).toBe('invalid');
    expect(
      refusal(
        await run({
          op: 'card.reseal',
          id: sealed.card,
          rows: [{ table: 'card', id: sealed.card, column: 'title', value: 'In the open' }],
        }),
      ),
    ).toBe('applied');
    expect(await mark(sealed.card)).toBeNull();
    // Plain, into a sealed board: carried until sealed.
    expect(
      refusal(
        await run({
          op: 'card.moveToBoard',
          id: sealed.card,
          boardId: sealed.b,
          listId: sealed.backlog,
          position: 'a2',
          labelIds: [],
        }),
      ),
    ).toBe('applied');
    expect(await carried(sealed.card)).toEqual(['card.title']);
    // Between two plain boards nothing is carried, and the labels are matched here as they always were.
    const other = await boardBeside(sealed.w, false);
    const card = id();
    await run({
      op: 'card.create',
      id: card,
      listId: plain.backlog,
      title: 'Plain card',
      position: 'a0',
    });
    expect(
      refusal(
        await run({
          op: 'card.moveToBoard',
          id: card,
          boardId: other.b,
          listId: other.backlog,
          position: 'a0',
        }),
      ),
    ).toBe('applied');
    expect(await carried(card)).toEqual([]);
    expect(await mark(card)).toBeNull();
  });
});

describe(`content written to a board that is not sealed (${leg})`, () => {
  it('takes text as it always did, and refuses a sealed value nobody could read', async () => {
    const w = id();
    const b = id();
    expect(refusal(await run({ op: 'workspace.create', id: w, name: 'Plain' }))).toBe('applied');
    expect(
      refusal(
        await run({
          op: 'workspace.rename',
          id: w,
          name: sealedFor('workspace', w, 'workspace', w, 'name'),
        }),
      ),
    ).toBe('invalid');
    expect(
      refusal(
        await run({
          op: 'board.create',
          id: b,
          workspaceId: w,
          name: sealedFor('board', b, 'board', b, 'name'),
          color: '#16a34a',
        }),
      ),
    ).toBe('invalid');
    expect(
      refusal(
        await run({ op: 'board.create', id: b, workspaceId: w, name: 'Board', color: '#16a34a' }),
      ),
    ).toBe('applied');
  });
});

describe('the form of sealed content in an operation', () => {
  it('names only content columns, and takes a sealed value up to what the longest text seals to', () => {
    for (const args of Object.values(SEALED_ARGS))
      for (const each of args ?? []) expect(each.column).toMatch(/^(name|title|description|body)$/);
    const w = id();
    const value = sealedFor('workspace', w, 'workspace', w, 'name');
    expect(parseOp({ opId: id(), op: 'workspace.rename', id: w, name: value })).toMatchObject({
      ok: true,
    });
    const long = value.slice(0, -48) + 'Q'.repeat(sealedLimit(100));
    expect(parseOp({ opId: id(), op: 'workspace.rename', id: w, name: long })).toMatchObject({
      ok: false,
    });
  });
});

describe(`a sealed board, published (${leg})`, () => {
  const keyring = `ring_${'K'.repeat(40)}`;
  const publish = (b: string, extra: Record<string, unknown> = {}) =>
    run({ op: 'board.publish', id: b, ...extra });
  const publication = async (b: string) =>
    dbGet<{ keyring: string | null; secret: string | null }>(
      database,
      sql`SELECT keyring, secret FROM ${tablesOf(database).publication} WHERE board_id = ${b}`,
    );

  it('takes its keyring and its secret sealed for the publication at the board’s epoch, and nothing less', async () => {
    const { b, card } = await sealedBoard();
    const secret = sealedFor('board', b, 'publication', b, 'secret');
    // Without them, with one of them, a secret sealed for something else, or for another epoch: not published.
    expect(refusal(await publish(b))).toBe('invalid');
    // One without the other is not an operation at all.
    for (const half of [{ keyring }, { secret }])
      expect(parseOp({ opId: id(), op: 'board.publish', id: b, ...half }).ok).toBe(false);
    // Sealed for another row, the board's own name, or another column of the publication: not its secret.
    for (const other of [
      sealedFor('board', b, 'card', card, 'title'),
      sealedFor('board', b, 'board', b, 'name'),
      sealedFor('board', b, 'publication', b, 'keyring'),
      sealedFor('board', b, 'board', b, 'secret'),
    ])
      expect(refusal(await publish(b, { secret: other, keyring })), other).toBe('invalid');
    expect(
      refusal(
        await publish(b, { secret: sealedFor('board', id(), 'publication', b, 'secret'), keyring }),
      ),
    ).toBe('invalid');
    expect(
      refusal(
        await publish(b, { secret: sealedFor('board', b, 'publication', b, 'secret', 2), keyring }),
      ),
    ).toBe('stale');
    expect(await publication(b)).toBeUndefined();
    // As the browser makes them: kept as they came, and asked again, the same.
    const made = await publish(b, { secret, keyring });
    expect(refusal(made)).toBe('applied');
    expect(made.status === 'applied' ? made.rows.publication?.secret : undefined).toBe(secret);
    expect(await publication(b)).toEqual({ keyring, secret });
    const again = await publish(b, {
      secret: sealedFor('board', b, 'publication', b, 'secret'),
      keyring,
    });
    expect(again.status === 'applied' ? again.rows.publication?.secret : undefined).toBe(secret);
  });

  it('is published with neither when it is not sealed', async () => {
    const w = id();
    const b = id();
    expect(refusal(await run({ op: 'workspace.create', id: w, name: 'Plain' }))).toBe('applied');
    expect(
      refusal(
        await run({ op: 'board.create', id: b, workspaceId: w, name: 'Plain', color: '#16a34a' }),
      ),
    ).toBe('applied');
    expect(
      refusal(
        await publish(b, { secret: sealedFor('board', b, 'publication', b, 'secret'), keyring }),
      ),
    ).toBe('invalid');
    expect(refusal(await publish(b))).toBe('applied');
    expect(await publication(b)).toEqual({ keyring: null, secret: null });
  });

  it('moves on to a new epoch only with its keyring for the address, which is kept', async () => {
    const { b } = await sealedBoard();
    const secret = sealedFor('board', b, 'publication', b, 'secret');
    expect(refusal(await publish(b, { secret, keyring }))).toBe('applied');
    // Someone who cannot read the board still holds its key, so it needs a new epoch.
    await dbAll(
      database,
      sql`INSERT INTO ${tablesOf(database).contentKey} (scope, scope_id, account_id, epoch, record, created_at, updated_at)
          VALUES ('board', ${b}, ${'gone-account'}, 1, ${record}, ${NOW}, ${NOW}) RETURNING account_id`,
    );
    const rotate = { op: 'key.rotate', scope: 'board', scopeId: b, epoch: 2, record };
    expect(refusal(await run(rotate))).toBe('invalid');
    const board = () =>
      dbGet<{ epoch: number | string }>(
        database,
        sql`SELECT key_epoch AS epoch FROM ${tablesOf(database).board} WHERE id = ${b}`,
      );
    // Refused, nothing moved: the epoch, the old holder and the publication are as they were.
    expect(Number((await board())?.epoch)).toBe(1);
    expect((await publication(b))?.keyring).toBe(keyring);
    const next = `ring_${'N'.repeat(40)}`;
    expect(refusal(await run({ ...rotate, publication: next }))).toBe('applied');
    expect(Number((await board())?.epoch)).toBe(2);
    expect(await publication(b)).toEqual({ keyring: next, secret });
  });
});
