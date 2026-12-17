import { createHash } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import type { Database } from '../db/client';
import { dbAll, dbGet } from '../db/exec';
import { boardsAdministeredBy, boardsVisibleTo, workspacesOf, workspacesOwnedBy } from './can';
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
 * - `key.unlink`: whoever made the link, or someone who administers the container.
 *
 * A link is kept by the hash of its token, for seven days, and replaces any earlier link to the same person for the same container.
 */
export const LINK_DAYS = 7;
const DAY_MS = 86_400_000;

export const tokenHash = (token: string) => createHash('sha256').update(token).digest('base64url');

type KeyOp = Extract<OpRequest, { op: 'key.keep' | 'key.grant' | 'key.link' | 'key.unlink' }>;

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
