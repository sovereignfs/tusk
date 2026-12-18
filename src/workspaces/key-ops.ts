import { createHash } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import type { Database } from '../db/client';
import { dbAll, dbGet } from '../db/exec';
import {
  boardsAdministeredBy,
  boardsVisibleTo,
  heldByFormer,
  readers,
  workspacesOf,
  workspacesOwnedBy,
} from './can';
import type { OpRefusal, OpRequest, OpRows } from './format';
import type { KeyScope } from './keys';
import { tablesOf } from './tables';

/**
 * **Keys handed on** (RFC 0001 §3.4, task 20.4 slice (c)): the four operations on records of a container's keys, with the permission in each statement as
 * for every operation (DESIGN.md §7.1). The server reads none of what it keeps: a record is the keyring wrapped under someone's app key, sealed to them
 * through core, or wrapped under a link's secret. What it decides is who may hand a key to whom:
 *
 * - `key.keep`: anyone who can read a sealed container keeps their own record of it, and what was waiting for them there (a grant, a link) goes;
 * - `key.grant`, `key.link`: a holder of a record who can read the container, for someone else who can read it, under the container's current epoch;
 * - `key.unlink`: whoever made the link, or someone who administers the container;
 * - `key.rotate` (slice (d)): a holder of the current epoch who can read the container, when its key is with someone who no longer can, makes the next
 *   epoch: the container moves to it, the holder keeps their record of it, and every record, grant and link of someone who no longer reads it goes. The
 *   others who read it are then waiting for it, and are handed it as anyone added is. Rows keep the epoch they were sealed under, and a write under an
 *   older one is refused as stale (`content-check.ts`).
 *
 * A link is kept by the hash of its token, for seven days, and replaces any earlier link to the same person for the same container.
 */
export const LINK_DAYS = 7;
const DAY_MS = 86_400_000;

export const tokenHash = (token: string) => createHash('sha256').update(token).digest('base64url');

type KeyOp = Extract<
  OpRequest,
  { op: 'key.keep' | 'key.grant' | 'key.link' | 'key.unlink' | 'key.rotate' }
>;

/** Whether `who` can read the container: a workspace they are in, a board they see. */
export function reaches(tx: Database, scope: KeyScope, scopeId: string, who: string): SQL {
  return scope === 'workspace'
    ? sql`${scopeId} IN ${workspacesOf(tx, who)}`
    : sql`${scopeId} IN ${boardsVisibleTo(tx, who)}`;
}

const containerOf = (tx: Database, scope: KeyScope) => {
  const t = tablesOf(tx);
  return scope === 'workspace' ? t.workspace : t.board;
};

const epochOf = (value: number | string | null | undefined) =>
  value === null || value === undefined ? null : Number(value);

export async function applyKeyOp(
  tx: Database,
  accountId: string,
  request: KeyOp,
  now: number,
): Promise<OpRows | OpRefusal> {
  const t = tablesOf(tx);
  const { scope, scopeId } = request;
  const container = containerOf(tx, scope);

  if (request.op === 'key.unlink') {
    const administers =
      scope === 'workspace'
        ? sql`${scopeId} IN ${workspacesOwnedBy(tx, accountId)}`
        : sql`${scopeId} IN ${boardsAdministeredBy(tx, accountId)}`;
    const gone = await dbAll(
      tx,
      sql`DELETE FROM ${t.contentLink}
          WHERE scope = ${scope} AND scope_id = ${scopeId} AND account_id = ${request.accountId}
            AND (created_by = ${accountId} OR ${administers}) RETURNING 1 AS one`,
    );
    return gone.length === 0 ? 'not_found' : {};
  }

  if (request.op === 'key.rotate') {
    // The container moves on one epoch, only from the one the caller holds, and only while someone who stopped reading still has its key.
    const moved = await dbAll(
      tx,
      sql`UPDATE ${container} SET key_epoch = ${request.epoch}
          WHERE id = ${scopeId} AND key_epoch = ${request.epoch - 1} AND ${reaches(tx, scope, scopeId, accountId)}
            AND EXISTS (SELECT 1 FROM ${t.contentKey} WHERE scope = ${scope} AND scope_id = ${scopeId} AND account_id = ${accountId}
                          AND epoch = ${request.epoch - 1})
            AND ${heldByFormer(tx, scope, scopeId)}
          RETURNING id`,
    );
    if (moved.length === 0) {
      // Why not, for the browser: another holder moved it first (stale), nothing to move (invalid), or not the caller's to move (not there).
      const found = await dbGet<{ epoch: number | string | null; holds: number | string | null }>(
        tx,
        sql`SELECT key_epoch AS epoch,
              (SELECT epoch FROM ${t.contentKey} WHERE scope = ${scope} AND scope_id = ${scopeId} AND account_id = ${accountId}) AS holds
            FROM ${container} WHERE id = ${scopeId} AND ${reaches(tx, scope, scopeId, accountId)}`,
      );
      if (!found || found.holds === null) return 'not_found';
      const epoch = epochOf(found.epoch);
      if (epoch === null) return 'invalid';
      return request.epoch <= epoch ? 'stale' : 'invalid';
    }
    // A published board's address goes on reading it (task 20.5): its keyring, with the new epoch, under the link's secret, comes with the move or the move
    // does not happen. A board that is not published takes none.
    if (scope === 'board') {
      const published = await dbGet<{ one: number }>(
        tx,
        sql`SELECT 1 AS one FROM ${t.publication} WHERE board_id = ${scopeId} AND keyring IS NOT NULL`,
      );
      // A refusal here undoes the move above with the rest of the transaction (`apply.ts` throws on it).
      if (published && request.publication === undefined) return 'invalid';
      if (published)
        await dbAll(
          tx,
          sql`UPDATE ${t.publication} SET keyring = ${request.publication} WHERE board_id = ${scopeId} RETURNING board_id`,
        );
    }
    await dbAll(
      tx,
      sql`UPDATE ${t.contentKey} SET epoch = ${request.epoch}, record = ${request.record}, updated_at = ${now}
          WHERE scope = ${scope} AND scope_id = ${scopeId} AND account_id = ${accountId} RETURNING account_id`,
    );
    const readable = readers(tx);
    for (const table of [t.contentKey, t.contentGrant, t.contentLink])
      await dbAll(
        tx,
        sql`DELETE FROM ${table} WHERE scope = ${scope} AND scope_id = ${scopeId}
              AND NOT EXISTS (SELECT 1 FROM ${readable} r WHERE r.scope = ${scope} AND r.scope_id = ${scopeId} AND r.account_id = ${table}.account_id)
            RETURNING 1 AS one`,
      );
    // What was waiting under the old epoch is of no use now: the ones it was for are waiting for the new one.
    for (const table of [t.contentGrant, t.contentLink])
      await dbAll(
        tx,
        sql`DELETE FROM ${table} WHERE scope = ${scope} AND scope_id = ${scopeId} AND epoch < ${request.epoch} RETURNING 1 AS one`,
      );
    return {};
  }

  if (request.op === 'key.keep') {
    const found = await dbGet<{ epoch: number | string | null }>(
      tx,
      sql`SELECT key_epoch AS epoch FROM ${container} WHERE id = ${scopeId} AND ${reaches(tx, scope, scopeId, accountId)}`,
    );
    if (!found) return 'not_found';
    const epoch = epochOf(found.epoch);
    if (epoch === null || request.epoch > epoch) return 'invalid';
    // A record is never put back to an older keyring than the one kept: an epoch only moves on.
    const kept = await dbAll(
      tx,
      sql`INSERT INTO ${t.contentKey} (scope, scope_id, account_id, epoch, record, created_at, updated_at)
          VALUES (${scope}, ${scopeId}, ${accountId}, ${request.epoch}, ${request.record}, ${now}, ${now})
          ON CONFLICT (scope, scope_id, account_id) DO UPDATE SET epoch = excluded.epoch, record = excluded.record, updated_at = excluded.updated_at
          WHERE ${t.contentKey}.epoch <= excluded.epoch
          RETURNING account_id`,
    );
    if (kept.length === 0) return 'stale';
    await dbAll(
      tx,
      sql`DELETE FROM ${t.contentGrant} WHERE scope = ${scope} AND scope_id = ${scopeId} AND account_id = ${accountId} RETURNING 1 AS one`,
    );
    await dbAll(
      tx,
      sql`DELETE FROM ${t.contentLink} WHERE scope = ${scope} AND scope_id = ${scopeId} AND account_id = ${accountId} RETURNING 1 AS one`,
    );
    return {};
  }

  // A grant or a link: from a holder who can read it, to someone else who can, under the container's current epoch.
  if (request.accountId === accountId) return 'not_found';
  const found = await dbGet<{ epoch: number | string | null }>(
    tx,
    sql`SELECT key_epoch AS epoch FROM ${container}
        WHERE id = ${scopeId} AND ${reaches(tx, scope, scopeId, accountId)} AND ${reaches(tx, scope, scopeId, request.accountId)}
          AND EXISTS (SELECT 1 FROM ${t.contentKey} WHERE scope = ${scope} AND scope_id = ${scopeId} AND account_id = ${accountId})`,
  );
  if (!found) return 'not_found';
  const epoch = epochOf(found.epoch);
  if (epoch === null) return 'invalid';
  if (request.epoch !== epoch) return 'stale';

  if (request.op === 'key.grant') {
    await dbAll(
      tx,
      sql`INSERT INTO ${t.contentGrant} (scope, scope_id, account_id, from_account_id, epoch, record, created_at)
          VALUES (${scope}, ${scopeId}, ${request.accountId}, ${accountId}, ${request.epoch}, ${request.record}, ${now})
          ON CONFLICT (scope, scope_id, account_id) DO UPDATE SET from_account_id = excluded.from_account_id, epoch = excluded.epoch,
            record = excluded.record, created_at = excluded.created_at
          RETURNING account_id`,
    );
    return {};
  }

  await dbAll(
    tx,
    sql`DELETE FROM ${t.contentLink} WHERE scope = ${scope} AND scope_id = ${scopeId} AND account_id = ${request.accountId} RETURNING 1 AS one`,
  );
  const made = await dbAll(
    tx,
    sql`INSERT INTO ${t.contentLink} (token_hash, scope, scope_id, account_id, created_by, epoch, record, expires_at, created_at)
        VALUES (${tokenHash(request.token)}, ${scope}, ${scopeId}, ${request.accountId}, ${accountId}, ${request.epoch}, ${request.record},
                ${now + LINK_DAYS * DAY_MS}, ${now})
        ON CONFLICT (token_hash) DO NOTHING RETURNING token_hash`,
  );
  return made.length === 0 ? 'invalid' : {};
}

/** Links that ran out unused, gone. Safe to run from any process at any time. Returns how many. */
export async function dropExpiredLinks(database: Database, now: number): Promise<number> {
  const { contentLink } = tablesOf(database);
  const gone = await dbAll(
    database,
    sql`DELETE FROM ${contentLink} WHERE expires_at <= ${now} RETURNING 1 AS one`,
  );
  return gone.length;
}
