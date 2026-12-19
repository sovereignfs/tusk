import type { KeyScope } from './keys';
import type { OpName } from './format';

/**
 * **Which arguments of which operations are content** (RFC 0001 §2, §4, task 20.4), in one place that the browser and the server share: the browser seals
 * each before an operation is sent to a sealed container (`seal-op.ts`), and the server checks each by its form, without opening it, against the row and
 * column it is written to and the container's current epoch (`apply.ts`). An argument here is a table's content column (`content.ts`'s `CONTENT_COLUMNS`).
 *
 * `row` names the argument that is the written row's id. `scope` is the container whose key seals it: a workspace's name is the workspace's; everything else
 * is its board's. A confirmation (`workspace.delete`, `board.delete`) is the name the person typed, checked in the browser against the name it opened, and
 * sent sealed for that row: the server cannot compare two values it cannot read, and checks that it is a value for that row and column.
 */
export interface SealedArg {
  readonly arg: string;
  readonly table: string;
  readonly column: string;
  readonly row: string;
  readonly scope: KeyScope;
  /** A confirmation: checked against the name in the browser, and by its form on the server. */
  readonly confirms?: true;
}

const of = (
  arg: string,
  table: string,
  row: string,
  scope: KeyScope,
  column = arg,
  confirms?: true,
): SealedArg => ({ arg, table, column, row, scope, ...(confirms ? { confirms } : {}) });

export const SEALED_ARGS: Partial<Record<OpName, readonly SealedArg[]>> = {
  'workspace.create': [of('name', 'workspace', 'id', 'workspace')],
  'workspace.rename': [of('name', 'workspace', 'id', 'workspace')],
  'workspace.delete': [of('name', 'workspace', 'id', 'workspace', 'name', true)],
  'board.create': [
    of('name', 'board', 'id', 'board'),
    of('backlogName', 'board_list', 'backlogId', 'board', 'name'),
  ],
  'board.update': [of('name', 'board', 'id', 'board'), of('description', 'board', 'id', 'board')],
  'board.delete': [of('name', 'board', 'id', 'board', 'name', true)],
  'list.create': [of('name', 'board_list', 'id', 'board')],
  'list.rename': [of('name', 'board_list', 'id', 'board')],
  'card.create': [of('title', 'card', 'id', 'board')],
  'card.rename': [of('title', 'card', 'id', 'board')],
  'card.describe': [of('description', 'card', 'id', 'board')],
  'label.create': [of('name', 'label', 'id', 'board')],
  'label.update': [of('name', 'label', 'id', 'board')],
  'item.add': [of('title', 'checklist_item', 'id', 'board')],
  'item.rename': [of('title', 'checklist_item', 'id', 'board')],
  'comment.add': [of('body', 'comment', 'id', 'board')],
  'comment.edit': [of('body', 'comment', 'id', 'board')],
};
