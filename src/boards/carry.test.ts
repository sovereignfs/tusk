import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openContent, sealContent } from '../cipher/content';
import { type Keyring, newKeyring } from '../cipher/keyring';
import type { ContentTarget } from '../cipher/sealed-form';
import type { Database } from '../db/client';
import { dbGet } from '../db/exec';
import { testTarget } from '../db/test-support';
import { openStoreBesideAuth } from '../sync/test-support';
import { applyOp } from '../workspaces/apply';
import { carriedFor } from '../workspaces/carry';
import { openText } from '../workspaces/content';
import { cardDetail } from '../workspaces/reads';
import { tablesOf } from '../workspaces/tables';
import { parseOp } from '../workspaces/validate';
import { type CarryDeps, labelsThere, resealCard } from './carry';

/**
 * **A card carried between sealed boards, with real keys** (task 20.4): its content sealed for the board it was on, moved, and sealed anew in the browser
 * for the one it is on, which opens it with that board's key alone. The browser's half (`carry.ts`) runs against the server's (`card.reseal`, the carried
 * read) with nothing between them but what a request would carry.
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

const ada = crypto.randomUUID();
const record = `rec_${'A'.repeat(40)}`;
const id = () => crypto.randomUUID();

async function run(value: Record<string, unknown>): Promise<boolean> {
  const parsed = parseOp({ opId: crypto.randomUUID(), ...value });
  if (!parsed.ok) throw new Error(parsed.reason);
  const result = await applyOp(database, ada, parsed.value, { now: Date.now() });
  return result.status === 'applied';
}

/** Ada's browser, holding the keyrings given: reads and operations go straight to the server's code. */
function browser(rings: Map<string, Keyring>): CarryDeps {
  return {
    ringOf: (scope, scopeId) => rings.get(`${scope}:${scopeId}`),
    fetch: (async (input: string) => {
      const cardId = /^\/api\/cards\/([^/]+)\/carried$/.exec(input)?.[1] ?? '';
      const carried = await carriedFor(database, ada, cardId);
      return carried
        ? new Response(JSON.stringify(carried), { status: 200 })
        : new Response(null, { status: 404 });
    }) as typeof fetch,
    send: run,
  };
}

const at = (boardId: string, table: string, row: string, column: string): ContentTarget => ({
  scope: 'board',
  scopeId: boardId,
  table,
  row,
  column,
});

describe(`a card carried between sealed boards, with real keys (${leg})`, () => {
  it('is sealed anew for the board it moves to, its checklist and comments too, and opens there with that board’s key alone', async () => {
    const w = id();
    const [from, to] = [id(), id()];
    const [fromList, toList] = [id(), id()];
    const rings = new Map<string, Keyring>([
      [`workspace:${w}`, newKeyring()],
      [`board:${from}`, newKeyring()],
      [`board:${to}`, newKeyring()],
    ]);
    const ring = (key: string) => rings.get(key) as Keyring;
    const seal = (boardId: string, table: string, row: string, column: string, text: string) =>
      sealContent(ring(`board:${boardId}`), 1, at(boardId, table, row, column), text);
    expect(
      await run({
        op: 'workspace.create',
        id: w,
        name: await sealContent(
          ring(`workspace:${w}`),
          1,
          { scope: 'workspace', scopeId: w, table: 'workspace', row: w, column: 'name' },
          'Ours',
        ),
        key: { epoch: 1, record },
      }),
    ).toBe(true);
    for (const [b, list] of [
      [from, fromList],
      [to, toList],
    ] as const)
      expect(
        await run({
          op: 'board.create',
          id: b,
          workspaceId: w,
          name: await seal(b, 'board', b, 'name', 'A board'),
          color: '#16a34a',
          key: { epoch: 1, record },
          backlogId: list,
          backlogName: await seal(b, 'board_list', list, 'name', 'Backlog'),
        }),
      ).toBe(true);
    const card = id();
    const item = id();
    const comment = id();
    const label = id();
    expect(
      await run({
        op: 'card.create',
        id: card,
        listId: fromList,
        title: await seal(from, 'card', card, 'title', 'Fix the gate'),
        position: 'a0',
      }),
    ).toBe(true);
    expect(
      await run({
        op: 'card.describe',
        id: card,
        description: await seal(from, 'card', card, 'description', 'The latch sticks'),
      }),
    ).toBe(true);
    expect(
      await run({
        op: 'item.add',
        id: item,
        cardId: card,
        title: await seal(from, 'checklist_item', item, 'title', 'Buy oil'),
        position: 'a0',
      }),
    ).toBe(true);
    expect(
      await run({
        op: 'comment.add',
        id: comment,
        cardId: card,
        body: await seal(from, 'comment', comment, 'body', 'Done by Friday?'),
      }),
    ).toBe(true);
    expect(
      await run({
        op: 'label.create',
        id: label,
        boardId: from,
        name: await seal(from, 'label', label, 'name', 'Garden'),
        color: '#16a34a',
      }),
    ).toBe(true);
    expect(await run({ op: 'card.addLabel', cardId: card, labelId: label })).toBe(true);

    // The move: its label made on the other board, sealed for it, and named in the move.
    const deps = browser(rings);
    const labelIds = await labelsThere(
      [{ name: 'Garden', color: '#16a34a' }],
      { id: to, name: 'A board', lists: [], members: [], sealed: true, labels: [] },
      deps,
    );
    expect(labelIds).toHaveLength(1);
    expect(
      await run({
        op: 'card.moveToBoard',
        id: card,
        boardId: to,
        listId: toList,
        position: 'a0',
        labelIds,
      }),
    ).toBe(true);
    expect((await carriedFor(database, ada, card))?.rows).toHaveLength(4);

    // A browser that holds only the board it moved to cannot open what is still sealed for the other: it leaves it for one that can.
    const onlyThere = new Map([[`board:${to}`, ring(`board:${to}`)]]);
    expect(await resealCard(card, browser(onlyThere))).toEqual({ done: false, sealed: 0 });

    // Ada's browser holds both: everything is sealed for where it is, and opens there with that board's key alone.
    expect(await resealCard(card, deps)).toEqual({ done: true, sealed: 4 });
    expect((await carriedFor(database, ada, card))?.rows).toEqual([]);
    const there = ring(`board:${to}`);
    const read = await cardDetail(database, ada, card);
    expect(await openContent(there, read?.title ?? '', at(to, 'card', card, 'title'))).toBe(
      'Fix the gate',
    );
    expect(
      await openContent(there, read?.description ?? '', at(to, 'card', card, 'description')),
    ).toBe('The latch sticks');
    expect(
      await openContent(
        there,
        read?.items[0]?.title ?? '',
        at(to, 'checklist_item', item, 'title'),
      ),
    ).toBe('Buy oil');
    const { comment: comments } = tablesOf(database);
    const stored = await dbGet<{ body: string }>(
      database,
      sql`SELECT body FROM ${comments} WHERE id = ${comment}`,
    );
    const body = openText('comment', comment, 'body', stored?.body ?? '');
    expect(await openContent(there, body, at(to, 'comment', comment, 'body'))).toBe(
      'Done by Friday?',
    );
    // And not with the old one.
    await expect(openContent(ring(`board:${from}`), read?.title ?? '')).rejects.toThrow();

    // A copy there is sealed for its own rows the same way.
    const copy = id();
    expect(await run({ op: 'card.clone', id: card, newId: copy })).toBe(true);
    expect(await resealCard(copy, deps)).toEqual({ done: true, sealed: 3 });
    const copied = await cardDetail(database, ada, copy);
    expect(await openContent(there, copied?.title ?? '', at(to, 'card', copy, 'title'))).toBe(
      'Fix the gate',
    );
  });
});
