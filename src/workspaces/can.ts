import { type SQL, sql } from 'drizzle-orm';
import type { Database } from '../db/client';
import { tablesOf } from './tables';

/**
 * Who may do what, as **subqueries** that a statement carries (DESIGN.md §7.1, §7.2): never a check first and a write after. Each is "the ids this
 * account may reach", to be put after `id IN` or `board_id IN`, with the account bound as a value. A row that is not reachable is, to this account, not there,
 * and the statement affects nothing.
 *
 *  - `workspacesOwnedBy`, `workspacesOf`   the workspaces an account owns, and is in.
 *  - `boardsVisibleTo`   a public board of a workspace one is in, a board one is a member of, and every board of a workspace one owns (private included).
 *  - `boardsEditableBy`  a board one is a member of, and that is not archived. **Only membership edits**: a workspace owner who is not a member sees and
 *                        administers a board and does not touch its cards (§7.2).
 *  - `boardsOwnedBy`  a board one is the *owner* of (a member with the owner role), that is not archived: who may delete another member's comment (§7.2)
 *  - `boardsAdministeredBy`  a board one owns, and every board of a workspace one owns. Archived or not: restoring one is administration.
 */
export function workspacesOwnedBy(database: Database, accountId: string): SQL {
  const { workspaceMember } = tablesOf(database);
  return sql`(SELECT workspace_id FROM ${workspaceMember} WHERE account_id = ${accountId} AND role = 'owner')`;
}

export function workspacesOf(database: Database, accountId: string): SQL {
  const { workspaceMember } = tablesOf(database);
  return sql`(SELECT workspace_id FROM ${workspaceMember} WHERE account_id = ${accountId})`;
}

export function boardsVisibleTo(database: Database, accountId: string): SQL {
  const { board, boardMember } = tablesOf(database);
  return sql`(
    SELECT id FROM ${board} WHERE visibility = 'public' AND workspace_id IN ${workspacesOf(database, accountId)}
    UNION SELECT board_id FROM ${boardMember} WHERE account_id = ${accountId}
    UNION SELECT id FROM ${board} WHERE workspace_id IN ${workspacesOwnedBy(database, accountId)}
  )`;
}

export function boardsEditableBy(database: Database, accountId: string): SQL {
  const { board, boardMember } = tablesOf(database);
  return sql`(
    SELECT m.board_id FROM ${boardMember} m JOIN ${board} b ON b.id = m.board_id
    WHERE m.account_id = ${accountId} AND b.archived_at IS NULL
  )`;
}

export function boardsAdministeredBy(database: Database, accountId: string): SQL {
  const { board, boardMember } = tablesOf(database);
  return sql`(
    SELECT board_id FROM ${boardMember} WHERE account_id = ${accountId} AND role = 'owner'
    UNION SELECT id FROM ${board} WHERE workspace_id IN ${workspacesOwnedBy(database, accountId)}
  )`;
}

export function boardsOwnedBy(database: Database, accountId: string): SQL {
  const { board, boardMember } = tablesOf(database);
  return sql`(
    SELECT m.board_id FROM ${boardMember} m JOIN ${board} b ON b.id = m.board_id
    WHERE m.account_id = ${accountId} AND m.role = 'owner' AND b.archived_at IS NULL
  )`;
}

/**
 * **Who can read each workspace and board**, as `(scope, scope_id, account_id)` rows (RFC 0001 §3.3): a workspace's members; a board's members, every member
 * of its workspace when it is public, and its workspace's owners. What the keys follow (who holds one, who is waiting for one, who must lose one), the same
 * rule as `workspacesOf` and `boardsVisibleTo` read from the other side.
 */
export function readers(tx: Database): SQL {
  const { workspaceMember, boardMember, board } = tablesOf(tx);
  return sql`(
    SELECT 'workspace' AS scope, workspace_id AS scope_id, account_id FROM ${workspaceMember}
    UNION SELECT 'board', board_id, account_id FROM ${boardMember}
    UNION SELECT 'board', b.id, wm.account_id FROM ${board} b JOIN ${workspaceMember} wm ON wm.workspace_id = b.workspace_id
          WHERE b.visibility = 'public' OR wm.role = 'owner'
  )`;
}

/**
 * Whether a container's key is with someone who **can no longer read it** (task 20.4 slice (d)): a record kept, a grant or a link waiting, for an account that
 * is not among its readers. Such a container needs a new epoch, made by a holder who still reads (`key.rotate`), which takes those away. `scopeId` is a value
 * or a column of the statement it is put in.
 */
export function heldByFormer(
  tx: Database,
  scope: 'workspace' | 'board',
  scopeId: SQL | string,
): SQL {
  const { contentKey, contentGrant, contentLink } = tablesOf(tx);
  const former = (table: typeof contentKey | typeof contentGrant | typeof contentLink) =>
    sql`EXISTS (SELECT 1 FROM ${table} h WHERE h.scope = ${scope} AND h.scope_id = ${scopeId}
          AND NOT EXISTS (SELECT 1 FROM ${readers(tx)} r WHERE r.scope = ${scope} AND r.scope_id = ${scopeId} AND r.account_id = h.account_id))`;
  return sql`(${former(contentKey)} OR ${former(contentGrant)} OR ${former(contentLink)})`;
}
