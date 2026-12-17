import { sql } from 'drizzle-orm';
import type { Database } from '../db/client';
import { dbAll } from '../db/exec';
import { boardsVisibleTo, workspacesOf } from './can';
import type { KeyScope } from './keys';
import { tablesOf } from './tables';

/** A holder's record of a container's key, as the browser is given it (RFC 0001 §3.3). */
export interface KeyRecord {
  readonly scope: KeyScope;
  readonly scopeId: string;
  readonly epoch: number;
  readonly record: string;
}

/**
 * **The caller's own records,** of the workspaces they are in and the boards they can see (task 20.4). The permission is in the statement: a record of a
 * container the account can no longer reach is not given, even while it is still stored (a new epoch, slice (d), is what takes it away).
 */
export async function recordsOf(database: Database, accountId: string): Promise<KeyRecord[]> {
  const { contentKey } = tablesOf(database);
  const rows = await dbAll<{
    scope: string;
    scope_id: string;
    epoch: number | string;
    record: string;
  }>(
    database,
    sql`SELECT scope, scope_id, epoch, record FROM ${contentKey}
        WHERE account_id = ${accountId}
          AND ((scope = 'workspace' AND scope_id IN ${workspacesOf(database, accountId)})
            OR (scope = 'board' AND scope_id IN ${boardsVisibleTo(database, accountId)}))
        ORDER BY scope, scope_id`,
  );
  return rows.map((row) => ({
    scope: row.scope as KeyScope,
    scopeId: row.scope_id,
    epoch: Number(row.epoch),
    record: row.record,
  }));
}

/** `GET /api/keys/content`: the signed-in person's records. The account is the session's, given by `accountRoute`. Nothing is written. */
export async function getKeyRecords(accountId: string, database: Database): Promise<Response> {
  return new Response(JSON.stringify({ records: await recordsOf(database, accountId) }), {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
