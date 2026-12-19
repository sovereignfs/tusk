import {
  type Parsed,
  type Parser,
  hhmm,
  isoDate,
  nullable,
  oneOf,
  text,
  uuid,
} from '../access/parse';
import { HEX_COLOR } from '../lists/colors';
import { isPosition } from '../position';
import {
  OPS,
  type OpName,
  type OpRequest,
  RESEAL_PAGE,
  type ResealRow,
  TOKEN_PATTERN,
  WORKSPACE_LIMITS,
} from './format';
import { isSealedContent } from '../cipher/sealed-form';
import { KEY_RECORD, parseNewKey } from './keys';

/**
 * The rules for an operation (DESIGN.md §7.3), **in one module, run in both places**: in the browser before it is sent, so a person is told at once, and
 * on the server for everything it receives. Pure. A reason never contains the input.
 *
 * An operation is a closed record: the keys of its kind and nothing else, so that a device cannot say more than the server reads.
 */
const no = (reason: string): Parsed<never> => ({ ok: false, reason });

/**
 * **Content may come sealed** (RFC 0001 §4, task 20.4): a value in the form of sealed content is taken in place of text, up to what text of the field's
 * length can seal to, since the server cannot count its characters. Whether it belongs where it is written, and under which epoch, is `apply.ts`'s to check
 * (`content-check.ts`); whether plain text is allowed there too.
 */
export const sealedLimit = (chars: number): number => Math.ceil(((4 * chars + 64) * 4) / 3) + 256;
const content =
  (chars: number, plain: Parser<string>): Parser<string> =>
  (value) =>
    typeof value === 'string' && isSealedContent(value)
      ? value.length <= sealedLimit(chars)
        ? { ok: true, value }
        : { ok: false, reason: 'too long' }
      : plain(value);

const NAME = content(WORKSPACE_LIMITS.nameChars, text(1, WORKSPACE_LIMITS.nameChars));

/** The arguments each kind takes, beside `opId` and `op`. */
export const ARGUMENTS: Record<OpName, readonly string[]> = {
  'workspace.create': ['id', 'name', 'key'],
  'workspace.rename': ['id', 'name'],
  'workspace.delete': ['id', 'name'],
  'member.add': ['workspaceId', 'email'],
  'member.setRole': ['workspaceId', 'accountId', 'role'],
  'member.remove': ['workspaceId', 'accountId'],
  'member.leave': ['workspaceId'],
  'board.create': ['id', 'workspaceId', 'name', 'color', 'key', 'backlogId', 'backlogName'],
  'list.create': ['id', 'boardId', 'name', 'position'],
  'list.rename': ['id', 'name'],
  'list.move': ['id', 'position'],
  'list.delete': ['id'],
  'card.create': ['id', 'listId', 'title', 'position'],
  'card.move': ['id', 'listId', 'position'],
  'card.archive': ['id'],
  'card.restore': ['id'],
  'card.delete': ['id'],
  'card.rename': ['id', 'title'],
  'card.describe': ['id', 'description'],
  'board.update': ['id', 'name', 'color', 'description'],
  'board.archive': ['id'],
  'board.restore': ['id'],
  'board.delete': ['id', 'name'],
  'board.setVisibility': ['id', 'visibility'],
  'boardMember.add': ['boardId', 'accountId'],
  'boardMember.setRole': ['boardId', 'accountId', 'role'],
  'boardMember.remove': ['boardId', 'accountId'],
  'board.join': ['id'],
  'board.leave': ['id'],
  'card.setDue': ['id', 'dueDate', 'dueTime', 'dueEnd'],
  'label.create': ['id', 'boardId', 'name', 'color'],
  'label.update': ['id', 'name', 'color'],
  'label.delete': ['id'],
  'card.addLabel': ['cardId', 'labelId'],
  'card.removeLabel': ['cardId', 'labelId'],
  'card.assign': ['cardId', 'accountId'],
  'card.unassign': ['cardId', 'accountId'],
  'item.add': ['id', 'cardId', 'title', 'position'],
  'item.rename': ['id', 'title'],
  'item.tick': ['id'],
  'item.untick': ['id'],
  'item.move': ['id', 'position'],
  'item.delete': ['id'],
  'comment.add': ['id', 'cardId', 'body'],
  'comment.edit': ['id', 'body'],
  'comment.delete': ['id'],
  'card.moveToBoard': ['id', 'boardId', 'listId', 'position', 'labelIds'],
  'card.clone': ['id', 'newId'],
  'board.publish': ['id', 'secret', 'keyring'],
  'board.unpublish': ['id'],
  'key.keep': ['scope', 'scopeId', 'epoch', 'record'],
  'key.grant': ['scope', 'scopeId', 'accountId', 'epoch', 'record'],
  'key.link': ['scope', 'scopeId', 'accountId', 'token', 'epoch', 'record'],
  'key.unlink': ['scope', 'scopeId', 'accountId'],
  'key.rotate': ['scope', 'scopeId', 'epoch', 'record', 'publication'],
  'card.reseal': ['id', 'rows'],
};

/** A comment is text with its line breaks, kept as written; a blank one is not a comment. */
const COMMENT = content(WORKSPACE_LIMITS.commentChars, text(1, WORKSPACE_LIMITS.commentChars));

/** A label's name may be empty: a colour alone is a label (DESIGN.md §15.2). */
const LABEL_NAME = content(
  WORKSPACE_LIMITS.labelNameChars,
  text(0, WORKSPACE_LIMITS.labelNameChars),
);

const VISIBILITY = oneOf('public', 'private');

const BOARD_DESCRIPTION = content(
  WORKSPACE_LIMITS.boardDescriptionChars,
  text(0, WORKSPACE_LIMITS.boardDescriptionChars),
);

const DESCRIPTION = content(
  WORKSPACE_LIMITS.descriptionChars,
  text(0, WORKSPACE_LIMITS.descriptionChars),
);

const TITLE = content(WORKSPACE_LIMITS.cardTitleChars, text(1, WORKSPACE_LIMITS.cardTitleChars));

const POSITION: Parser<string> = (value) =>
  typeof value === 'string' && value.length <= WORKSPACE_LIMITS.positionChars && isPosition(value)
    ? { ok: true, value }
    : { ok: false, reason: 'not a position' };

/** What a row of `card.reseal` may be: a card's title or description, an item's title or a comment's body, each as its own operation takes it. */
const RESEAL_COLUMNS: Record<string, Parser<string>> = {
  'card.title': TITLE,
  'card.description': DESCRIPTION,
  'checklist_item.title': TITLE,
  'comment.body': COMMENT,
};
const RESEAL_KEYS = ['table', 'id', 'column', 'value'];

const ROLE = oneOf('owner', 'member');
/** An address as a person types it: one @ with something either side, no space. Whether it belongs to an account is the server's to say. */
const EMAIL = /^[^\s@]+@[^\s@]+$/;
const EMAIL_MAX = 254;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

export function parseOp(value: unknown): Parsed<OpRequest> {
  if (!isRecord(value)) return no('an operation is an object');
  const opId = uuid(value.opId);
  if (!opId.ok) return no('opId: not an id');
  const name = value.op;
  if (typeof name !== 'string' || !(OPS as readonly string[]).includes(name))
    return no('not an operation');
  const kind = name as OpName;
  const allowed = ['opId', 'op', ...ARGUMENTS[kind]];
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    return no('an operation names something it does not take');

  switch (kind) {
    case 'workspace.create':
    case 'workspace.rename':
    case 'workspace.delete': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      // A name is what is written, trimmed: a blank one is no name.
      const trimmed = typeof value.name === 'string' ? value.name.trim() : value.name;
      const parsed = NAME(trimmed);
      if (!parsed.ok) return no(`name: ${parsed.reason}`);
      if (kind === 'workspace.create') {
        const key = parseNewKey(value.key);
        if (!key.ok) return no(key.reason);
        return {
          ok: true,
          value: {
            opId: opId.value,
            op: kind,
            id: id.value,
            name: parsed.value,
            ...(key.value ? { key: key.value } : {}),
          },
        };
      }
      if (value.key !== undefined) return no('an operation names something it does not take');
      return { ok: true, value: { opId: opId.value, op: kind, id: id.value, name: parsed.value } };
    }
    case 'member.add': {
      const workspaceId = uuid(value.workspaceId);
      if (!workspaceId.ok) return no('workspaceId: not an id');
      // Trimmed and lower case, as accounts are looked up: an address is not told apart by its capitals.
      const typed =
        typeof value.email === 'string' ? value.email.trim().toLowerCase() : value.email;
      if (typeof typed !== 'string' || typed.length > EMAIL_MAX || !EMAIL.test(typed))
        return no('email: not an address');
      return {
        ok: true,
        value: { opId: opId.value, op: kind, workspaceId: workspaceId.value, email: typed },
      };
    }
    case 'member.setRole': {
      const workspaceId = uuid(value.workspaceId);
      if (!workspaceId.ok) return no('workspaceId: not an id');
      const accountId = text(1, 128)(value.accountId);
      if (!accountId.ok) return no('accountId: not an id');
      const role = ROLE(value.role);
      if (!role.ok) return no('role: not a role');
      return {
        ok: true,
        value: {
          opId: opId.value,
          op: kind,
          workspaceId: workspaceId.value,
          accountId: accountId.value,
          role: role.value,
        },
      };
    }
    case 'member.remove': {
      const workspaceId = uuid(value.workspaceId);
      if (!workspaceId.ok) return no('workspaceId: not an id');
      const accountId = text(1, 128)(value.accountId);
      if (!accountId.ok) return no('accountId: not an id');
      return {
        ok: true,
        value: {
          opId: opId.value,
          op: kind,
          workspaceId: workspaceId.value,
          accountId: accountId.value,
        },
      };
    }
    case 'member.leave': {
      const workspaceId = uuid(value.workspaceId);
      if (!workspaceId.ok) return no('workspaceId: not an id');
      return { ok: true, value: { opId: opId.value, op: kind, workspaceId: workspaceId.value } };
    }
    case 'board.create': {
      const id = uuid(value.id);
      const workspaceId = uuid(value.workspaceId);
      if (!id.ok || !workspaceId.ok) return no('not an id');
      const name = NAME(typeof value.name === 'string' ? value.name.trim() : value.name);
      if (!name.ok) return no(`name: ${name.reason}`);
      if (typeof value.color !== 'string' || !HEX_COLOR.test(value.color))
        return no('color: not a colour');
      const key = parseNewKey(value.key);
      if (!key.ok) return no(key.reason);
      // The first list, named in the browser so that a sealed board's is sealed too: both or neither.
      if ((value.backlogId === undefined) !== (value.backlogName === undefined))
        return no('backlog: an id and a name, or neither');
      let backlog: { backlogId: string; backlogName: string } | undefined;
      if (value.backlogId !== undefined) {
        const backlogId = uuid(value.backlogId);
        const backlogName = NAME(value.backlogName);
        if (!backlogId.ok || !backlogName.ok || backlogId.value === id.value)
          return no('backlog: not a list');
        backlog = { backlogId: backlogId.value, backlogName: backlogName.value };
      }
      return {
        ok: true,
        value: {
          opId: opId.value,
          op: kind,
          id: id.value,
          workspaceId: workspaceId.value,
          name: name.value,
          color: value.color,
          ...(key.value ? { key: key.value } : {}),
          ...backlog,
        },
      };
    }
    case 'list.create': {
      const id = uuid(value.id);
      const boardId = uuid(value.boardId);
      if (!id.ok || !boardId.ok) return no('not an id');
      const name = NAME(typeof value.name === 'string' ? value.name.trim() : value.name);
      if (!name.ok) return no(`name: ${name.reason}`);
      const position = POSITION(value.position);
      if (!position.ok) return no('position: not a position');
      return {
        ok: true,
        value: {
          opId: opId.value,
          op: kind,
          id: id.value,
          boardId: boardId.value,
          name: name.value,
          position: position.value,
        },
      };
    }
    case 'list.rename': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      const name = NAME(typeof value.name === 'string' ? value.name.trim() : value.name);
      if (!name.ok) return no(`name: ${name.reason}`);
      return { ok: true, value: { opId: opId.value, op: kind, id: id.value, name: name.value } };
    }
    case 'list.move': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      const position = POSITION(value.position);
      if (!position.ok) return no('position: not a position');
      return {
        ok: true,
        value: { opId: opId.value, op: kind, id: id.value, position: position.value },
      };
    }
    case 'list.delete': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      return { ok: true, value: { opId: opId.value, op: kind, id: id.value } };
    }
    case 'card.create': {
      const id = uuid(value.id);
      const listId = uuid(value.listId);
      if (!id.ok || !listId.ok) return no('not an id');
      const title = TITLE(typeof value.title === 'string' ? value.title.trim() : value.title);
      if (!title.ok) return no(`title: ${title.reason}`);
      const position = POSITION(value.position);
      if (!position.ok) return no('position: not a position');
      return {
        ok: true,
        value: {
          opId: opId.value,
          op: kind,
          id: id.value,
          listId: listId.value,
          title: title.value,
          position: position.value,
        },
      };
    }
    case 'card.move': {
      const id = uuid(value.id);
      const listId = uuid(value.listId);
      if (!id.ok || !listId.ok) return no('not an id');
      const position = POSITION(value.position);
      if (!position.ok) return no('position: not a position');
      return {
        ok: true,
        value: {
          opId: opId.value,
          op: kind,
          id: id.value,
          listId: listId.value,
          position: position.value,
        },
      };
    }
    case 'card.archive':
    case 'card.restore':
    case 'card.delete': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      return { ok: true, value: { opId: opId.value, op: kind, id: id.value } };
    }
    case 'card.rename': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      const title = TITLE(typeof value.title === 'string' ? value.title.trim() : value.title);
      if (!title.ok) return no(`title: ${title.reason}`);
      return { ok: true, value: { opId: opId.value, op: kind, id: id.value, title: title.value } };
    }
    case 'card.describe': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      const description = DESCRIPTION(value.description);
      if (!description.ok) return no(`description: ${description.reason}`);
      return {
        ok: true,
        value: { opId: opId.value, op: kind, id: id.value, description: description.value },
      };
    }
    case 'board.update': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      const name = NAME(typeof value.name === 'string' ? value.name.trim() : value.name);
      if (!name.ok) return no(`name: ${name.reason}`);
      if (typeof value.color !== 'string' || !HEX_COLOR.test(value.color))
        return no('color: not a colour');
      const description = BOARD_DESCRIPTION(value.description);
      if (!description.ok) return no(`description: ${description.reason}`);
      return {
        ok: true,
        value: {
          opId: opId.value,
          op: kind,
          id: id.value,
          name: name.value,
          color: value.color,
          description: description.value,
        },
      };
    }
    case 'board.archive':
    case 'board.restore': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      return { ok: true, value: { opId: opId.value, op: kind, id: id.value } };
    }
    case 'board.delete': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      // The name is compared as it is typed, so it is not trimmed: a deletion is not done by accident.
      const name = NAME(value.name);
      if (!name.ok) return no(`name: ${name.reason}`);
      return { ok: true, value: { opId: opId.value, op: kind, id: id.value, name: name.value } };
    }
    case 'board.setVisibility': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      const visibility = VISIBILITY(value.visibility);
      if (!visibility.ok) return no('visibility: not a visibility');
      return {
        ok: true,
        value: { opId: opId.value, op: kind, id: id.value, visibility: visibility.value },
      };
    }
    case 'boardMember.add':
    case 'boardMember.remove': {
      const boardId = uuid(value.boardId);
      if (!boardId.ok) return no('boardId: not an id');
      const accountId = text(1, 128)(value.accountId);
      if (!accountId.ok) return no('accountId: not an id');
      return {
        ok: true,
        value: { opId: opId.value, op: kind, boardId: boardId.value, accountId: accountId.value },
      };
    }
    case 'boardMember.setRole': {
      const boardId = uuid(value.boardId);
      if (!boardId.ok) return no('boardId: not an id');
      const accountId = text(1, 128)(value.accountId);
      if (!accountId.ok) return no('accountId: not an id');
      const role = ROLE(value.role);
      if (!role.ok) return no('role: not a role');
      return {
        ok: true,
        value: {
          opId: opId.value,
          op: kind,
          boardId: boardId.value,
          accountId: accountId.value,
          role: role.value,
        },
      };
    }
    case 'board.join':
    case 'board.leave': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      return { ok: true, value: { opId: opId.value, op: kind, id: id.value } };
    }
    case 'card.setDue': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      const dueDate = nullable(isoDate)(value.dueDate);
      if (!dueDate.ok) return no('dueDate: not a date');
      const dueTime = nullable(hhmm)(value.dueTime);
      if (!dueTime.ok) return no('dueTime: not a time');
      // There is no time without a date (DESIGN.md §11).
      if (dueDate.value === null && dueTime.value !== null)
        return no('dueTime: a time needs a date');
      // An end is optional (a request from before it has none), needs a time, and is after it (task 19.5).
      const dueEnd =
        value.dueEnd === undefined
          ? { ok: true as const, value: null }
          : nullable(hhmm)(value.dueEnd);
      if (!dueEnd.ok) return no('dueEnd: not a time');
      if (dueEnd.value !== null && (dueTime.value === null || dueEnd.value <= dueTime.value))
        return no('dueEnd: an end needs a time, and is after it');
      return {
        ok: true,
        value: {
          opId: opId.value,
          op: kind,
          id: id.value,
          dueDate: dueDate.value,
          dueTime: dueTime.value,
          dueEnd: dueEnd.value,
        },
      };
    }
    case 'label.create': {
      const id = uuid(value.id);
      const boardId = uuid(value.boardId);
      if (!id.ok || !boardId.ok) return no('not an id');
      const name = LABEL_NAME(typeof value.name === 'string' ? value.name.trim() : value.name);
      if (!name.ok) return no(`name: ${name.reason}`);
      if (typeof value.color !== 'string' || !HEX_COLOR.test(value.color))
        return no('color: not a colour');
      return {
        ok: true,
        value: {
          opId: opId.value,
          op: kind,
          id: id.value,
          boardId: boardId.value,
          name: name.value,
          color: value.color,
        },
      };
    }
    case 'label.update': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      const name = LABEL_NAME(typeof value.name === 'string' ? value.name.trim() : value.name);
      if (!name.ok) return no(`name: ${name.reason}`);
      if (typeof value.color !== 'string' || !HEX_COLOR.test(value.color))
        return no('color: not a colour');
      return {
        ok: true,
        value: { opId: opId.value, op: kind, id: id.value, name: name.value, color: value.color },
      };
    }
    case 'label.delete': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      return { ok: true, value: { opId: opId.value, op: kind, id: id.value } };
    }
    case 'card.addLabel':
    case 'card.removeLabel': {
      const cardId = uuid(value.cardId);
      const labelId = uuid(value.labelId);
      if (!cardId.ok || !labelId.ok) return no('not an id');
      return {
        ok: true,
        value: { opId: opId.value, op: kind, cardId: cardId.value, labelId: labelId.value },
      };
    }
    case 'card.assign':
    case 'card.unassign': {
      const cardId = uuid(value.cardId);
      if (!cardId.ok) return no('cardId: not an id');
      const accountId = text(1, 128)(value.accountId);
      if (!accountId.ok) return no('accountId: not an id');
      return {
        ok: true,
        value: { opId: opId.value, op: kind, cardId: cardId.value, accountId: accountId.value },
      };
    }
    case 'item.add': {
      const id = uuid(value.id);
      const cardId = uuid(value.cardId);
      if (!id.ok || !cardId.ok) return no('not an id');
      const title = TITLE(typeof value.title === 'string' ? value.title.trim() : value.title);
      if (!title.ok) return no(`title: ${title.reason}`);
      const position = POSITION(value.position);
      if (!position.ok) return no('position: not a position');
      return {
        ok: true,
        value: {
          opId: opId.value,
          op: kind,
          id: id.value,
          cardId: cardId.value,
          title: title.value,
          position: position.value,
        },
      };
    }
    case 'item.rename': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      const title = TITLE(typeof value.title === 'string' ? value.title.trim() : value.title);
      if (!title.ok) return no(`title: ${title.reason}`);
      return { ok: true, value: { opId: opId.value, op: kind, id: id.value, title: title.value } };
    }
    case 'item.move': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      const position = POSITION(value.position);
      if (!position.ok) return no('position: not a position');
      return {
        ok: true,
        value: { opId: opId.value, op: kind, id: id.value, position: position.value },
      };
    }
    case 'item.tick':
    case 'item.untick':
    case 'item.delete': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      return { ok: true, value: { opId: opId.value, op: kind, id: id.value } };
    }
    case 'comment.add': {
      const id = uuid(value.id);
      const cardId = uuid(value.cardId);
      if (!id.ok || !cardId.ok) return no('not an id');
      const body = COMMENT(value.body);
      if (!body.ok || (typeof value.body === 'string' && value.body.trim() === ''))
        return no('body: nothing to say');
      return {
        ok: true,
        value: { opId: opId.value, op: kind, id: id.value, cardId: cardId.value, body: body.value },
      };
    }
    case 'comment.edit': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      const body = COMMENT(value.body);
      if (!body.ok || (typeof value.body === 'string' && value.body.trim() === ''))
        return no('body: nothing to say');
      return { ok: true, value: { opId: opId.value, op: kind, id: id.value, body: body.value } };
    }
    case 'comment.delete': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      return { ok: true, value: { opId: opId.value, op: kind, id: id.value } };
    }
    case 'card.moveToBoard': {
      const id = uuid(value.id);
      const boardId = uuid(value.boardId);
      const listId = uuid(value.listId);
      if (!id.ok || !boardId.ok || !listId.ok) return no('not an id');
      const position = POSITION(value.position);
      if (!position.ok) return no('position: not a position');
      let labelIds: string[] | undefined;
      if (value.labelIds !== undefined) {
        if (
          !Array.isArray(value.labelIds) ||
          value.labelIds.length > WORKSPACE_LIMITS.labelsPerBoard
        )
          return no('labelIds: not labels');
        labelIds = [];
        for (const each of value.labelIds) {
          const label = uuid(each);
          if (!label.ok || labelIds.includes(label.value)) return no('labelIds: not labels');
          labelIds.push(label.value);
        }
      }
      return {
        ok: true,
        value: {
          opId: opId.value,
          op: kind,
          id: id.value,
          boardId: boardId.value,
          listId: listId.value,
          position: position.value,
          ...(labelIds ? { labelIds } : {}),
        },
      };
    }
    case 'card.reseal': {
      const id = uuid(value.id);
      if (!id.ok) return no('not an id');
      if (!Array.isArray(value.rows) || value.rows.length === 0 || value.rows.length > RESEAL_PAGE)
        return no('rows: not rows');
      const rows: ResealRow[] = [];
      for (const each of value.rows as unknown[]) {
        if (!isRecord(each) || Object.keys(each).some((key) => !RESEAL_KEYS.includes(key)))
          return no('rows: not a row');
        const row = uuid(each.id);
        if (!row.ok) return no('rows: not an id');
        const parser = RESEAL_COLUMNS[`${String(each.table)}.${String(each.column)}`];
        if (!parser) return no('rows: not a column');
        const parsed = parser(each.value);
        if (!parsed.ok) return no(`rows: ${parsed.reason}`);
        if (rows.some((other) => other.id === row.value && other.column === each.column))
          return no('rows: twice');
        rows.push({
          table: each.table as ResealRow['table'],
          id: row.value,
          column: each.column as ResealRow['column'],
          value: parsed.value,
        });
      }
      return { ok: true, value: { opId: opId.value, op: kind, id: id.value, rows } };
    }
    case 'card.clone': {
      const id = uuid(value.id);
      const newId = uuid(value.newId);
      if (!id.ok || !newId.ok) return no('not an id');
      return { ok: true, value: { opId: opId.value, op: kind, id: id.value, newId: newId.value } };
    }
    case 'board.publish':
    case 'board.unpublish': {
      const id = uuid(value.id);
      if (!id.ok) return no('id: not an id');
      if (kind === 'board.unpublish' || (value.secret === undefined && value.keyring === undefined))
        return { ok: true, value: { opId: opId.value, op: kind, id: id.value } };
      // A sealed board's: both or neither. Their forms are checked against the board where it is held (`apply.ts`).
      if (typeof value.secret !== 'string' || !isSealedContent(value.secret))
        return no('secret: not sealed');
      if (typeof value.keyring !== 'string' || !KEY_RECORD.test(value.keyring))
        return no('keyring: not a record');
      return {
        ok: true,
        value: {
          opId: opId.value,
          op: kind,
          id: id.value,
          secret: value.secret,
          keyring: value.keyring,
        },
      };
    }
    case 'key.keep':
    case 'key.grant':
    case 'key.link':
    case 'key.unlink':
    case 'key.rotate': {
      if (value.scope !== 'workspace' && value.scope !== 'board') return no('scope: not a scope');
      const scopeId = uuid(value.scopeId);
      if (!scopeId.ok) return no('scopeId: not an id');
      const base = { opId: opId.value, scope: value.scope, scopeId: scopeId.value } as const;
      let accountId = '';
      if (kind !== 'key.keep' && kind !== 'key.rotate') {
        // An account is better-auth's user id, which is not a UUID: taken as the other operations take one.
        const parsed = text(1, 128)(value.accountId);
        if (!parsed.ok) return no('accountId: not an id');
        accountId = parsed.value;
      }
      if (kind === 'key.unlink') return { ok: true, value: { ...base, op: kind, accountId } };
      const epoch = value.epoch;
      if (typeof epoch !== 'number' || !Number.isInteger(epoch) || epoch < 1 || epoch > 1_000_000)
        return no('epoch: not an epoch');
      if (typeof value.record !== 'string' || !KEY_RECORD.test(value.record))
        return no('record: not a record');
      const record = value.record;
      if (kind === 'key.keep') return { ok: true, value: { ...base, op: kind, epoch, record } };
      if (kind === 'key.rotate') {
        if (value.publication === undefined)
          return { ok: true, value: { ...base, op: kind, epoch, record } };
        if (
          value.scope !== 'board' ||
          typeof value.publication !== 'string' ||
          !KEY_RECORD.test(value.publication)
        )
          return no('publication: not a record');
        return {
          ok: true,
          value: { ...base, op: kind, epoch, record, publication: value.publication },
        };
      }
      if (kind === 'key.grant')
        return { ok: true, value: { ...base, op: kind, accountId, epoch, record } };
      if (typeof value.token !== 'string' || !TOKEN_PATTERN.test(value.token))
        return no('token: not a token');
      return {
        ok: true,
        value: { ...base, op: kind, accountId, token: value.token, epoch, record },
      };
    }
  }
}
