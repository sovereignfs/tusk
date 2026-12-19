import { index, primaryKey, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { app } from './app';
import { counter, epochMs, hhmm, id, isoDate, position, ref } from './columns';

/** The tables of workspaces, boards and cards; see `schema/sqlite/workspaces.ts`, which says what each is. */

export const workspace = app.table('workspace', {
  id: id('id'),
  name: text('name').notNull(),
  keyEpoch: counter('key_epoch'),
  createdBy: ref('created_by').notNull(),
  createdAt: epochMs('created_at').notNull(),
  updatedAt: epochMs('updated_at').notNull(),
});

export const workspaceMember = app.table(
  'workspace_member',
  {
    workspaceId: ref('workspace_id').notNull(),
    accountId: ref('account_id').notNull(),
    /** `owner` or `member` (§7.2). */
    role: text('role').notNull(),
    addedBy: ref('added_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.accountId] }),
    index('workspace_member_account_idx').on(table.accountId),
  ],
);

export const board = app.table(
  'board',
  {
    id: id('id'),
    workspaceId: ref('workspace_id').notNull(),
    name: text('name').notNull(),
    /** `#rrggbb`, any colour (§17.7). */
    color: text('color').notNull(),
    description: text('description'),
    /** `public` (everyone in the workspace sees it) or `private` (its members and the workspace's owners; §14.3). */
    visibility: text('visibility').notNull(),
    /** When it was archived, or null. An archived board is read-only for everyone (§14.4). */
    archivedAt: epochMs('archived_at'),
    /** Moved on by every operation on the board, so that an open board can tell it has changed (§14.7). */
    version: counter('version').notNull().default(1),
    keyEpoch: counter('key_epoch'),
    createdBy: ref('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (table) => [index('board_workspace_idx').on(table.workspaceId)],
);

export const boardMember = app.table(
  'board_member',
  {
    boardId: ref('board_id').notNull(),
    accountId: ref('account_id').notNull(),
    workspaceId: ref('workspace_id').notNull(),
    /** `owner` or `member` (§7.2). */
    role: text('role').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.boardId, table.accountId] }),
    index('board_member_account_idx').on(table.accountId),
  ],
);

export const boardList = app.table(
  'board_list',
  {
    id: id('id'),
    boardId: ref('board_id').notNull(),
    name: text('name').notNull(),
    position: position('position').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (table) => [index('board_list_board_idx').on(table.boardId, table.position)],
);

export const card = app.table(
  'card',
  {
    id: id('id'),
    boardId: ref('board_id').notNull(),
    listId: ref('list_id').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    dueDate: isoDate('due_date'),
    dueTime: hhmm('due_time'),
    /** When a card that starts at `due_time` ends, the same day (task 19.5): `HH:MM` after it, or null. */
    dueEnd: hhmm('due_end'),
    /** The due date and time (`YYYY-MM-DD HH:MM`) a reminder was last claimed for, as on a Desk card (task 8.6). */
    remindedFor: text('reminded_for'),
    position: position('position').notNull(),
    /** When it was archived, or null (§15.8). */
    archivedAt: epochMs('archived_at'),
    /**
     * When it was moved or copied to or within a sealed board and some of its content is still sealed for where it was (task 20.4): the browser of
     * an editor seals it anew (`card.reseal`), and this is cleared once nothing is left. Null otherwise.
     */
    carriedAt: epochMs('carried_at'),
    createdBy: ref('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (table) => [
    index('card_list_idx').on(table.listId, table.position),
    index('card_board_idx').on(table.boardId),
  ],
);

export const label = app.table(
  'label',
  {
    id: id('id'),
    boardId: ref('board_id').notNull(),
    name: text('name').notNull(),
    color: text('color').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  (table) => [index('label_board_idx').on(table.boardId)],
);

export const cardLabel = app.table(
  'card_label',
  {
    cardId: ref('card_id').notNull(),
    labelId: ref('label_id').notNull(),
    boardId: ref('board_id').notNull(),
  },
  (table) => [primaryKey({ columns: [table.cardId, table.labelId] })],
);

export const cardAssignee = app.table(
  'card_assignee',
  {
    cardId: ref('card_id').notNull(),
    accountId: ref('account_id').notNull(),
    boardId: ref('board_id').notNull(),
    assignedBy: ref('assigned_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.cardId, table.accountId] }),
    index('card_assignee_account_idx').on(table.accountId),
  ],
);

export const checklistItem = app.table(
  'checklist_item',
  {
    id: id('id'),
    cardId: ref('card_id').notNull(),
    boardId: ref('board_id').notNull(),
    title: text('title').notNull(),
    completedAt: epochMs('completed_at'),
    position: position('position').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  (table) => [index('checklist_item_card_idx').on(table.cardId, table.position)],
);

export const comment = app.table(
  'comment',
  {
    id: id('id'),
    cardId: ref('card_id').notNull(),
    boardId: ref('board_id').notNull(),
    authorId: ref('author_id').notNull(),
    body: text('body').notNull(),
    createdAt: epochMs('created_at').notNull(),
    editedAt: epochMs('edited_at'),
  },
  (table) => [index('comment_card_idx').on(table.cardId, table.createdAt)],
);

export const activity = app.table(
  'activity',
  {
    id: id('id'),
    boardId: ref('board_id').notNull(),
    /** The card it is about, which may be gone: activity outlives its card (§15.6). */
    cardId: ref('card_id'),
    actorId: ref('actor_id').notNull(),
    kind: text('kind').notNull(),
    /** JSON text: the names the sentence needs, as they were (§15.6). */
    details: text('details').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  (table) => [
    index('activity_board_idx').on(table.boardId, table.createdAt),
    index('activity_card_idx').on(table.cardId, table.createdAt),
  ],
);

export const contentKey = app.table(
  'content_key',
  {
    scope: text('scope').notNull(),
    scopeId: ref('scope_id').notNull(),
    accountId: ref('account_id').notNull(),
    epoch: counter('epoch').notNull(),
    record: text('record').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.scopeId, table.accountId] }),
    index('content_key_account_idx').on(table.accountId),
  ],
);

export const publication = app.table(
  'publication',
  {
    boardId: ref('board_id').primaryKey(),
    /** 32 random bytes, base64url: the address of a published board (§14.6). */
    token: text('token').notNull(),
    createdBy: ref('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    /**
     * A sealed board's keyring, wrapped under the link's secret, which is after `#` in the address and never reaches the server (RFC 0001 §5, task 20.5);
     * `null` for a board that is not sealed.
     */
    keyring: text('keyring'),
    /** The link's secret, sealed under the board's key, so that whoever reads the board can make the address again and give a new epoch to the keyring. */
    secret: text('secret'),
  },
  (table) => [uniqueIndex('publication_token_idx').on(table.token)],
);

export const notice = app.table(
  'notice',
  {
    id: id('id'),
    accountId: ref('account_id').notNull(),
    kind: text('kind').notNull(),
    actorId: ref('actor_id'),
    workspaceId: ref('workspace_id'),
    boardId: ref('board_id'),
    cardId: ref('card_id'),
    details: text('details').notNull(),
    createdAt: epochMs('created_at').notNull(),
    /** When the job that sends notices outside the app claimed it (DESIGN.md §25.2), which is the one claim there is: null until a process has. */
    sentAt: epochMs('sent_at'),
    /** When the person read it, or null (task 8.7). A notice is also read when it is at or before `account_settings.inbox_seen_at`, which is what "Mark all read" moves on. */
    readAt: epochMs('read_at'),
    /** When the person dismissed it, or null: a dismissed notice is shown nowhere and counts for nothing (task 8.7). */
    dismissedAt: epochMs('dismissed_at'),
  },
  (table) => [index('notice_account_idx').on(table.accountId, table.createdAt)],
);

/**
 * **A key waiting for a person, sealed to them through core** (RFC 0001 §3.4, task 20.4 slice (c)): in suite mode, a holder's browser seals a container's
 * keyring to someone who can read it and holds no record yet, with the SDK's `share`, and the server keeps it here until that person's browser opens it and
 * keeps its own record (`content_key`). One per person and container; `epoch` is the latest the keyring holds. Opaque to the server.
 */
export const contentGrant = app.table(
  'content_grant',
  {
    scope: text('scope').notNull(),
    scopeId: ref('scope_id').notNull(),
    accountId: ref('account_id').notNull(),
    fromAccountId: ref('from_account_id').notNull(),
    epoch: counter('epoch').notNull(),
    record: text('record').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.scopeId, table.accountId] }),
    index('content_grant_account_idx').on(table.accountId),
    index('content_grant_from_idx').on(table.fromAccountId),
  ],
);

/**
 * **A key in a link, for one person** (RFC 0001 §3.4, task 20.4 slice (c)): standalone, with no core to seal to someone, a container's keyring is wrapped
 * under a secret that only the link's fragment carries, which no browser sends; the server keeps the wrapped keyring by the hash of the link's token, for the
 * one account it was made for, until it is used, revoked, or seven days have passed.
 */
export const contentLink = app.table(
  'content_link',
  {
    tokenHash: text('token_hash').primaryKey(),
    scope: text('scope').notNull(),
    scopeId: ref('scope_id').notNull(),
    accountId: ref('account_id').notNull(),
    createdBy: ref('created_by').notNull(),
    epoch: counter('epoch').notNull(),
    record: text('record').notNull(),
    expiresAt: epochMs('expires_at').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  (table) => [
    index('content_link_account_idx').on(table.accountId),
    index('content_link_created_by_idx').on(table.createdBy),
    index('content_link_scope_idx').on(table.scopeId),
  ],
);
