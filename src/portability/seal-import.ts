import { sealContent } from '../cipher/content';
import type { KeyScope, Keyring } from '../cipher/keyring';
import type { ContentTarget } from '../cipher/sealed-form';
import type { BoardPart, TuskExport, WorkspacePart } from './format';

/**
 * **An import sealed in the browser** (RFC 0001 §5, task 20.5): for a person whose new workspaces and boards are sealed, what an import makes is sealed as
 * what they make by hand is. Every row is given a new id here, each workspace and board a fresh keyring at epoch 1 with the person's record of it
 * (`keyRecord`), and every text is sealed for its new row; the server takes the ids as given and holds each value to its row
 * (`src/workspaces/import.ts`). **Only the server's part goes:** the Desk is imported on the device, and comments and activity are a record the import
 * does not write, so none of it is sent.
 */
export type KeyFor = (
  scope: KeyScope,
  scopeId: string,
) => Promise<{ ring: Keyring; record: string }>;

async function sealBoard(board: BoardPart, keyFor: KeyFor): Promise<BoardPart> {
  const id = crypto.randomUUID();
  const { ring, record } = await keyFor('board', id);
  const seal = (table: string, row: string, column: string, text: string) => {
    if (text === '') return Promise.resolve(text);
    const target: ContentTarget = { scope: 'board', scopeId: id, table, row, column };
    return sealContent(ring, 1, target, text);
  };
  const labelIds = new Map(board.labels.map((label) => [label.id, crypto.randomUUID()]));
  const labels = await Promise.all(
    board.labels.map(async (label) => {
      const labelId = labelIds.get(label.id) as string;
      return { ...label, id: labelId, name: await seal('label', labelId, 'name', label.name) };
    }),
  );
  const lists = await Promise.all(
    board.lists.map(async (list) => {
      const listId = crypto.randomUUID();
      return {
        ...list,
        id: listId,
        name: await seal('board_list', listId, 'name', list.name),
        cards: await Promise.all(
          list.cards.map(async (card) => {
            const cardId = crypto.randomUUID();
            return {
              ...card,
              id: cardId,
              title: await seal('card', cardId, 'title', card.title),
              description: await seal('card', cardId, 'description', card.description),
              labels: card.labels.flatMap((each) => labelIds.get(each) ?? []),
              checklist: await Promise.all(
                card.checklist.map(async (item) => {
                  const itemId = crypto.randomUUID();
                  return {
                    ...item,
                    id: itemId,
                    title: await seal('checklist_item', itemId, 'title', item.title),
                  };
                }),
              ),
              comments: [],
            };
          }),
        ),
      };
    }),
  );
  return {
    ...board,
    id,
    name: await seal('board', id, 'name', board.name),
    description:
      board.description === null ? null : await seal('board', id, 'description', board.description),
    lists,
    labels,
    activity: [],
    keyRecord: record,
  };
}

async function sealWorkspace(workspace: WorkspacePart, keyFor: KeyFor): Promise<WorkspacePart> {
  const id = crypto.randomUUID();
  const { ring, record } = await keyFor('workspace', id);
  const target: ContentTarget = {
    scope: 'workspace',
    scopeId: id,
    table: 'workspace',
    row: id,
    column: 'name',
  };
  const boards: BoardPart[] = [];
  for (const board of workspace.boards) boards.push(await sealBoard(board, keyFor));
  return {
    ...workspace,
    id,
    name: await sealContent(ring, 1, target, workspace.name),
    keyRecord: record,
    boards,
  };
}

/** The server's part of a file, sealed for new rows: what `POST /api/import?sealed=1` takes. */
export async function sealImport(file: TuskExport, keyFor: KeyFor): Promise<TuskExport> {
  const { desk: _desk, sealedDesk: _sealed, encrypted: _encrypted, ...rest } = file;
  return {
    ...rest,
    ...(file.board ? { board: await sealBoard(file.board, keyFor) } : {}),
    ...(file.workspace ? { workspace: await sealWorkspace(file.workspace, keyFor) } : {}),
    ...(file.workspaces
      ? {
          workspaces: await (async () => {
            const out: WorkspacePart[] = [];
            for (const each of file.workspaces ?? []) out.push(await sealWorkspace(each, keyFor));
            return out;
          })(),
        }
      : {}),
  };
}

/** The server's part of a file as it is, for a person whose new workspaces and boards are not sealed: no Desk goes to the server. */
export function serverPart(file: TuskExport): TuskExport {
  const { desk: _desk, sealedDesk: _sealed, encrypted: _encrypted, ...rest } = file;
  return rest;
}
