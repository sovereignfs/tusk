/**
 * **Which of a workspace's text columns are content** (RFC 0001 §2, §4): what a person wrote, sealed in the browser under the workspace's or the board's key
 * (`sealed-args.ts` names the operation arguments that write one, and `content-check.ts` holds them to their form). The server never reads one.
 *
 * **What stays readable** is what a query needs (RFC 0001 §2): structure, positions, due dates, archive and delete times and colours, and a column that holds
 * nothing: `NULL` and the empty text are not sealed, so that "has a description" is still a question the database can answer.
 *
 * Until task 20.6 these were also sealed by the server under an operator key (`TUSK_DB_ENCRYPTION`), which is gone.
 */
export const CONTENT_COLUMNS = {
  workspace: ['name'],
  board: ['name', 'description'],
  board_list: ['name'],
  card: ['title', 'description'],
  label: ['name'],
  checklist_item: ['title'],
  comment: ['body'],
  activity: ['details'],
  notice: ['details'],
} as const satisfies Record<string, readonly string[]>;

export type ContentTable = keyof typeof CONTENT_COLUMNS;

/**
 * Every text column of the workspace tables that is **not** content, with the table it is in: an id, a reference, a role, a kind, a position, a colour, a date or
 * a token. `content.test.ts` asks the schema for its text columns and fails for one that is in neither this list nor `CONTENT_COLUMNS`, so a new column is a
 * decision made in this file, and not a plain value that was forgotten.
 */
export const STRUCTURAL_TEXT_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  workspace: ['id', 'created_by'],
  workspace_member: ['workspace_id', 'account_id', 'role', 'added_by'],
  board: ['id', 'workspace_id', 'color', 'visibility', 'created_by'],
  board_member: ['board_id', 'account_id', 'workspace_id', 'role'],
  board_list: ['id', 'board_id', 'position'],
  card: [
    'id',
    'board_id',
    'list_id',
    'due_date',
    'due_time',
    'due_end',
    'reminded_for',
    'position',
    'created_by',
  ],
  label: ['id', 'board_id', 'color'],
  card_label: ['card_id', 'label_id', 'board_id'],
  card_assignee: ['card_id', 'account_id', 'board_id', 'assigned_by'],
  checklist_item: ['id', 'card_id', 'board_id', 'position'],
  comment: ['id', 'card_id', 'board_id', 'author_id'],
  activity: ['id', 'board_id', 'card_id', 'actor_id', 'kind'],
  // The keyring is wrapped under the link's secret and the secret sealed under the board's key, both in the browser (RFC 0001 §5).
  publication: ['board_id', 'token', 'created_by', 'keyring', 'secret'],
  // A holder's keyring, wrapped in their browser under their app key: sealed already, and nothing the server can open (RFC 0001 §3.3).
  content_key: ['scope', 'scope_id', 'account_id', 'record'],
  content_grant: ['scope', 'scope_id', 'account_id', 'from_account_id', 'record'],
  content_link: ['token_hash', 'scope', 'scope_id', 'account_id', 'created_by', 'record'],
  notice: ['id', 'account_id', 'kind', 'actor_id', 'workspace_id', 'board_id', 'card_id'],
};
