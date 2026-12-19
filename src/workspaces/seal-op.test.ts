import { describe, expect, it } from 'vitest';
import { openContent, readSealed } from '../cipher/content';
import { type Keyring, newKeyring, nextEpoch } from '../cipher/keyring';
import { WAITING, hasSealed, maskTree, openTree } from '../cipher/open-tree';
import { CONTENT_COLUMNS } from './content';
import type { Op } from './format';
import { sealOp } from './seal-op';
import { SEALED_ARGS } from './sealed-args';
import { ARGUMENTS } from './validate';

/**
 * The browser's side of sealed workspace content (RFC 0001 §4, task 20.4, slice (b)), with real keys: an operation is sealed for the very row and column the
 * server checks it against, and what the server sends back is opened where it is found, and only there.
 */
const board = crypto.randomUUID();
const workspace = crypto.randomUUID();
const card = crypto.randomUUID();
const rings = new Map<string, Keyring>([
  [`board:${board}`, nextEpoch(newKeyring())],
  [`workspace:${workspace}`, newKeyring()],
]);
const ringOf = (scope: string, id: string) => rings.get(`${scope}:${id}`);

describe('which arguments are content', () => {
  it('names only arguments its operation takes, written to a content column of its table', () => {
    for (const [op, args] of Object.entries(SEALED_ARGS))
      for (const each of args ?? []) {
        expect(ARGUMENTS[op as Op['op']], op).toContain(each.arg);
        expect(ARGUMENTS[op as Op['op']], op).toContain(each.row);
        expect(
          (CONTENT_COLUMNS as Record<string, readonly string[]>)[each.table],
          `${op} ${each.table}`,
        ).toContain(each.column);
      }
  });
});

describe('an operation sealed before it is sent', () => {
  it('seals each content argument for its row and column under the latest epoch, and leaves the rest', async () => {
    const op: Op = { op: 'card.rename', id: card, title: 'Ship it' };
    const sealed = await sealOp(op, { boardId: board }, ringOf);
    expect(sealed.op).toBe('card.rename');
    expect(sealed.id).toBe(card);
    const read = readSealed(sealed.title);
    expect(read).toMatchObject({
      epoch: 2,
      target: { scope: 'board', scopeId: board, table: 'card', row: card, column: 'title' },
    });
    expect(await openContent(ringOf('board', board) as Keyring, sealed.title)).toBe('Ship it');

    // A board's own name is sealed with the board's key, a workspace's with the workspace's, without the screen saying which board it is on.
    const named = await sealOp(
      { op: 'board.update', id: board, name: 'Roadmap', color: '#16a34a', description: '' },
      {},
      ringOf,
    );
    expect(readSealed(named.name)?.target).toMatchObject({
      scope: 'board',
      scopeId: board,
      column: 'name',
    });
    // No description is no content.
    expect(named.description).toBe('');
    const renamed = await sealOp(
      { op: 'workspace.rename', id: workspace, name: 'Team' },
      {},
      ringOf,
    );
    expect(readSealed(renamed.name)?.target).toMatchObject({
      scope: 'workspace',
      scopeId: workspace,
    });
  });

  it('seals a new board’s name and its first list’s for the board it makes, with no board named by the screen', async () => {
    const made = crypto.randomUUID();
    const backlog = crypto.randomUUID();
    rings.set(`board:${made}`, newKeyring());
    const sealed = await sealOp(
      {
        op: 'board.create',
        id: made,
        workspaceId: workspace,
        name: 'Roadmap',
        color: '#2563eb',
        key: { epoch: 1, record: 'r' },
        backlogId: backlog,
        backlogName: 'Backlog',
      },
      {},
      ringOf,
    );
    expect(readSealed(sealed.name)?.target).toMatchObject({ scopeId: made, table: 'board' });
    expect(readSealed(sealed.backlogName ?? '')?.target).toEqual({
      scope: 'board',
      scopeId: made,
      table: 'board_list',
      row: backlog,
      column: 'name',
    });
    expect(await openContent(ringOf('board', made) as Keyring, sealed.backlogName ?? '')).toBe(
      'Backlog',
    );
  });

  it('sends text as it is to a board whose key this browser does not hold, and an operation with no content untouched', async () => {
    const elsewhere = crypto.randomUUID();
    const op: Op = { op: 'card.rename', id: card, title: 'Plain' };
    expect(await sealOp(op, { boardId: elsewhere }, ringOf)).toEqual(op);
    const move: Op = { op: 'card.move', id: card, listId: crypto.randomUUID(), position: 'a0' };
    expect(await sealOp(move, { boardId: board }, ringOf)).toBe(move);
  });
});

describe('what the server sends, opened', () => {
  it('opens every sealed value where it belongs, shows the rest as waiting, and leaves text', async () => {
    const other = crypto.randomUUID();
    const title = (
      await sealOp({ op: 'card.rename', id: card, title: 'Ship it' }, { boardId: board }, ringOf)
    ).title;
    const elsewhere = (
      await sealOp(
        { op: 'card.rename', id: other, title: 'Not mine' },
        { boardId: crypto.randomUUID() },
        () => nextEpoch(newKeyring()),
      )
    ).title;
    const sent = {
      board: { id: board, name: 'Plain name', version: 3 },
      cards: [
        { id: card, title, labels: [] },
        // A value copied onto another row: it does not open there.
        { id: other, title },
        // A value whose key is not held.
        { id: other, title: elsewhere },
      ],
    };
    expect(hasSealed(sent)).toBe(true);
    expect(maskTree(sent).cards.map((each) => each.title)).toEqual([WAITING, WAITING, WAITING]);
    const { value, waiting } = await openTree(sent, ringOf);
    expect(value.board).toEqual(sent.board);
    expect(value.cards.map((each) => each.title)).toEqual(['Ship it', WAITING, WAITING]);
    expect(waiting).toBe(2);
    expect(hasSealed(value)).toBe(false);
  });

  it('opens a name kept as a copy (an activity, a tile) where it is found, as long as its container’s key is held', async () => {
    const title = (
      await sealOp({ op: 'card.rename', id: card, title: 'Ship it' }, { boardId: board }, ringOf)
    ).title;
    const activity = crypto.randomUUID();
    const { value } = await openTree(
      { activity: [{ id: activity, kind: 'card.created', details: { title }, boardName: title }] },
      ringOf,
    );
    expect(value.activity[0]?.details.title).toBe('Ship it');
    expect(value.activity[0]?.boardName).toBe('Ship it');
  });
});
