import { sql } from 'drizzle-orm';
import type { Database } from '../db/client';
import { dbAll, dbGet } from '../db/exec';
import { boardsVisibleTo, heldByFormer, readers, workspacesOf } from './can';
import { TOKEN_PATTERN } from './format';
import { tokenHash } from './key-ops';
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

/** A key waiting for the caller, sealed to them through core by `fromAccountId` (task 20.4 slice (c)). */
export interface KeyGrant extends KeyRecord {
  readonly fromAccountId: string;
}

/** The caller's grants, of what they can still reach. */
export async function grantsFor(database: Database, accountId: string): Promise<KeyGrant[]> {
  const { contentGrant } = tablesOf(database);
  const rows = await dbAll<{
    scope: string;
    scope_id: string;
    from_account_id: string;
    epoch: number | string;
    record: string;
  }>(
    database,
    sql`SELECT scope, scope_id, from_account_id, epoch, record FROM ${contentGrant}
        WHERE account_id = ${accountId}
          AND ((scope = 'workspace' AND scope_id IN ${workspacesOf(database, accountId)})
            OR (scope = 'board' AND scope_id IN ${boardsVisibleTo(database, accountId)}))
        ORDER BY scope, scope_id`,
  );
  return rows.map((row) => ({
    scope: row.scope as KeyScope,
    scopeId: row.scope_id,
    fromAccountId: row.from_account_id,
    epoch: Number(row.epoch),
    record: row.record,
  }));
}

/** Someone who can read a sealed container the caller holds the keys of, and has not been given them yet. */
export interface Waiting {
  readonly scope: KeyScope;
  readonly scopeId: string;
  readonly accountId: string;
}

/**
 * **Who is waiting for a key the caller holds** (task 20.4 slice (c)): for each sealed workspace and board the caller can read and holds a record of, the
 * people who can read it too and hold no record of its current epoch, have no grant of it waiting, and no link to it that has not run out. A holder's
 * browser hands each a key (suite mode), or says that a link is needed (standalone).
 */
export async function waitingFor(
  database: Database,
  accountId: string,
  now: number,
): Promise<Waiting[]> {
  const t = tablesOf(database);
  // Who can read each container: a workspace's members; a board's members, every member of its workspace if it is public, and its workspace's owners.
  const readable = readers(database);
  const sealed = sql`(
    SELECT 'workspace' AS scope, id, key_epoch FROM ${t.workspace} WHERE key_epoch IS NOT NULL
    UNION SELECT 'board', id, key_epoch FROM ${t.board} WHERE key_epoch IS NOT NULL
  )`;
  const rows = await dbAll<{ scope: string; scope_id: string; account_id: string }>(
    database,
    sql`SELECT r.scope AS scope, r.scope_id AS scope_id, r.account_id AS account_id
        FROM ${readable} r
        JOIN ${sealed} c ON c.scope = r.scope AND c.id = r.scope_id
        JOIN ${t.contentKey} mine ON mine.scope = r.scope AND mine.scope_id = r.scope_id AND mine.account_id = ${accountId}
        WHERE r.account_id <> ${accountId}
          AND ((r.scope = 'workspace' AND r.scope_id IN ${workspacesOf(database, accountId)})
            OR (r.scope = 'board' AND r.scope_id IN ${boardsVisibleTo(database, accountId)}))
          AND NOT EXISTS (SELECT 1 FROM ${t.contentKey} k
                          WHERE k.scope = r.scope AND k.scope_id = r.scope_id AND k.account_id = r.account_id AND k.epoch = c.key_epoch)
          AND NOT EXISTS (SELECT 1 FROM ${t.contentGrant} g
                          WHERE g.scope = r.scope AND g.scope_id = r.scope_id AND g.account_id = r.account_id AND g.epoch = c.key_epoch)
          AND NOT EXISTS (SELECT 1 FROM ${t.contentLink} l
                          WHERE l.scope = r.scope AND l.scope_id = r.scope_id AND l.account_id = r.account_id AND l.epoch = c.key_epoch
                            AND l.expires_at > ${now})
        ORDER BY r.scope, r.scope_id, r.account_id`,
  );
  return rows.map((row) => ({
    scope: row.scope as KeyScope,
    scopeId: row.scope_id,
    accountId: row.account_id,
  }));
}

/** A container whose key the caller holds, at its current epoch, and that needs a new one. */
export interface Rekey {
  readonly scope: KeyScope;
  readonly scopeId: string;
  /** Its current epoch: the new one is the next. */
  readonly epoch: number;
  /** A published board's link secret, sealed under its key (task 20.5): the new keyring is wrapped under it too, in the same `key.rotate`. */
  readonly publication?: string;
}

/**
 * **What needs a new epoch, that the caller can make** (task 20.4 slice (d)): each sealed workspace and board the caller can read and holds a record of at
 * its current epoch, whose key is with someone who can no longer read it (`heldByFormer`): removed, left, a board made private, an owner made a member.
 * The caller's browser makes the next epoch and keeps it (`key.rotate`), and the others who read are handed it as anyone added is.
 */
export async function needingNewEpoch(database: Database, accountId: string): Promise<Rekey[]> {
  const t = tablesOf(database);
  const rows = await dbAll<{
    scope: string;
    scope_id: string;
    epoch: number | string;
    publication: string | null;
  }>(
    database,
    sql`SELECT 'workspace' AS scope, w.id AS scope_id, w.key_epoch AS epoch, NULL AS publication FROM ${t.workspace} w
          JOIN ${t.contentKey} mine ON mine.scope = 'workspace' AND mine.scope_id = w.id AND mine.account_id = ${accountId}
            AND mine.epoch = w.key_epoch
          WHERE w.id IN ${workspacesOf(database, accountId)} AND ${heldByFormer(database, 'workspace', sql`w.id`)}
        UNION ALL
        SELECT 'board', b.id, b.key_epoch, (SELECT p.secret FROM ${t.publication} p WHERE p.board_id = b.id) FROM ${t.board} b
          JOIN ${t.contentKey} mine ON mine.scope = 'board' AND mine.scope_id = b.id AND mine.account_id = ${accountId}
            AND mine.epoch = b.key_epoch
          WHERE b.id IN ${boardsVisibleTo(database, accountId)} AND ${heldByFormer(database, 'board', sql`b.id`)}
        ORDER BY 1, 2`,
  );
  return rows.map((row) => ({
    scope: row.scope as KeyScope,
    scopeId: row.scope_id,
    epoch: Number(row.epoch),
    ...(row.publication ? { publication: row.publication } : {}),
  }));
}

/** A link the caller made that has not been used or run out: who it is for, and until when. */
export interface MadeLink {
  readonly scope: KeyScope;
  readonly scopeId: string;
  readonly accountId: string;
  readonly expiresAt: number;
}

export async function linksMadeBy(
  database: Database,
  accountId: string,
  now: number,
): Promise<MadeLink[]> {
  const { contentLink } = tablesOf(database);
  const rows = await dbAll<{
    scope: string;
    scope_id: string;
    account_id: string;
    expires_at: number | string;
  }>(
    database,
    sql`SELECT scope, scope_id, account_id, expires_at FROM ${contentLink}
        WHERE created_by = ${accountId} AND expires_at > ${now}
        ORDER BY scope, scope_id, account_id`,
  );
  return rows.map((row) => ({
    scope: row.scope as KeyScope,
    scopeId: row.scope_id,
    accountId: row.account_id,
    expiresAt: Number(row.expires_at),
  }));
}

/**
 * **A link, opened by the one it was made for** (task 20.4 slice (c)): found by the hash of its token, and only for this account, before it runs out, and
 * while they can read the container. Anything else is not there. The record is the keyring wrapped under the link's secret, which only the link's fragment
 * carries; keeping their own record of it (`key.keep`) is what uses the link up.
 */
export async function linkFor(
  database: Database,
  accountId: string,
  token: string,
  now: number,
): Promise<KeyRecord | undefined> {
  const { contentLink } = tablesOf(database);
  const row = await dbGet<{
    scope: string;
    scope_id: string;
    epoch: number | string;
    record: string;
  }>(
    database,
    sql`SELECT scope, scope_id, epoch, record FROM ${contentLink}
        WHERE token_hash = ${tokenHash(token)} AND account_id = ${accountId} AND expires_at > ${now}
          AND ((scope = 'workspace' AND scope_id IN ${workspacesOf(database, accountId)})
            OR (scope = 'board' AND scope_id IN ${boardsVisibleTo(database, accountId)}))`,
  );
  return row
    ? {
        scope: row.scope as KeyScope,
        scopeId: row.scope_id,
        epoch: Number(row.epoch),
        record: row.record,
      }
    : undefined;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

/**
 * `GET /api/keys/content`: the signed-in person's records, the keys waiting for them, who is waiting for a key they hold, and the links they made that are
 * still open. The account is the session's, given by `accountRoute`. Nothing is written.
 */
export async function getKeyRecords(
  accountId: string,
  database: Database,
  now: number = Date.now(),
): Promise<Response> {
  return json({
    records: await recordsOf(database, accountId),
    grants: await grantsFor(database, accountId),
    waiting: await waitingFor(database, accountId, now),
    links: await linksMadeBy(database, accountId, now),
    rekey: await needingNewEpoch(database, accountId),
  });
}

/** `GET /api/keys/links/<token>`: a link, for the one it was made for. Anything else is a 404. */
export async function getKeyLink(
  accountId: string,
  database: Database,
  token: string,
  now: number = Date.now(),
): Promise<Response> {
  if (!TOKEN_PATTERN.test(token)) return json({ error: 'not_found' }, 404);
  const found = await linkFor(database, accountId, token, now);
  return found ? json({ link: found }) : json({ error: 'not_found' }, 404);
}
