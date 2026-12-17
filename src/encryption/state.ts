import { sql } from 'drizzle-orm';
import type { Database } from '../db/client';
import { dbAll, dbGet } from '../db/exec';
import { TABLES } from '../sync/format';
import { tableOf } from '../sync/tables';
import { STRUCTURAL_FIELDS, decodeFields } from '../sync/validate';
import * as postgresApp from '../db/schema/postgres/app';
import * as sqliteApp from '../db/schema/sqlite/app';
import { isAgeWrapped } from '../cipher/age-form';
import { DESK_KEY_RECORD } from '../cipher/desk-key';

/**
 * How a person's Desk is stored (DESIGN.md §9, RFC 0001 §3.2, §7), as the server knows it: `none` (plain, from before task 20.3), `moving` (being sealed in
 * the browser) or `personal` (sealed, and the server refuses a plain field). **Every Desk moves to `personal`:** the first device that opens the person's app
 * key makes their Desk key, which the server keeps **wrapped under the app key** (`deskKey`) and cannot open, and seals what is plain. `recipient` is the age
 * public key a Desk of the old kind was sealed to, while list keys are still wrapped to it. **No secret is ever here.** One way: a Desk does not go back.
 */
export type EncryptionMode = 'none' | 'moving' | 'personal';

export interface EncryptionState {
  readonly mode: EncryptionMode;
  /** The age public key a Desk of the old kind was sealed to, while some of its list keys still are. */
  readonly recipient: string | null;
  /** The Desk key, wrapped under the app key, once a device has made it. */
  readonly deskKey: string | null;
}

const table = (database: Database) =>
  database.dialect === 'postgres' ? postgresApp.accountSettings : sqliteApp.accountSettings;

const isMode = (value: unknown): value is EncryptionMode =>
  value === 'none' || value === 'moving' || value === 'personal';

export async function readEncryption(
  database: Database,
  accountId: string,
): Promise<EncryptionState> {
  const row = await dbGet<{
    mode: string;
    recipient: string | null;
    deskKey: string | null;
  }>(
    database,
    sql`SELECT encryption AS mode, recipient, desk_key AS "deskKey" FROM ${table(database)} WHERE account_id = ${accountId}`,
  );
  return {
    mode: row && isMode(row.mode) ? row.mode : 'none',
    recipient: row?.recipient ?? null,
    deskKey: row?.deskKey ?? null,
  };
}

/** Makes sure the account has a settings row to update; the rows are made on first use, as everything of an account is. */
async function ensureRow(database: Database, accountId: string, now: number): Promise<void> {
  await dbAll(
    database,
    sql`INSERT INTO ${table(database)} (account_id, created_at) VALUES (${accountId}, ${now})
        ON CONFLICT (account_id) DO NOTHING RETURNING account_id`,
  );
}

export type KeepResult =
  | { readonly ok: true; readonly state: EncryptionState }
  /** Not a wrapped Desk key. */
  | { readonly ok: false; readonly reason: 'invalid' }
  /** Another device made the Desk key first: this is the one to use. */
  | { readonly ok: false; readonly reason: 'already'; readonly state: EncryptionState };

/**
 * Keeps the person's Desk key, wrapped under their app key, **once**: a conditional update, so that two devices that make one at once end with the first's,
 * and the other is given it. A plain Desk starts to move (`none` to `moving`); a Desk of the old kind keeps its mode, and its list keys move to this key
 * (`finishRewrap`). The same record again is the same success, so that a request repeated is no error.
 */
export async function keepDeskKey(
  database: Database,
  accountId: string,
  deskKey: string,
  now: number,
): Promise<KeepResult> {
  if (!DESK_KEY_RECORD.test(deskKey)) return { ok: false, reason: 'invalid' };
  await ensureRow(database, accountId, now);
  await dbAll(
    database,
    sql`UPDATE ${table(database)}
        SET desk_key = ${deskKey}, encryption = CASE WHEN encryption = 'none' THEN 'moving' ELSE encryption END
        WHERE account_id = ${accountId} AND desk_key IS NULL RETURNING account_id`,
  );
  const state = await readEncryption(database, accountId);
  return state.deskKey === deskKey ? { ok: true, state } : { ok: false, reason: 'already', state };
}

/** How many of the account's lists still have their key in the old form, wrapped to an age key. */
export async function ageKeysRemaining(database: Database, accountId: string): Promise<number> {
  const rows = await dbAll<{ fields: string }>(
    database,
    sql`SELECT fields FROM ${tableOf(database, 'desk_list')} WHERE owner_id = ${accountId}`,
  );
  let count = 0;
  for (const row of rows) {
    const decoded = decodeFields(row.fields);
    const key = decoded.ok ? decoded.value.key : undefined;
    if (key && 'v' in key && typeof key.v === 'string' && isAgeWrapped(key.v)) count += 1;
  }
  return count;
}

export type RewrapResult =
  | { readonly ok: true; readonly state: EncryptionState }
  | { readonly ok: false; readonly reason: 'no_desk_key' }
  | { readonly ok: false; readonly reason: 'age_remains'; readonly remaining: number };

/**
 * A Desk of the old kind is off its age key (RFC 0001 §7.2): once it has a Desk key and none of its lists' keys is wrapped to the age key any more, the
 * recipient is cleared, and from then on the server refuses a list key in the old form for the account. Asked again when it is done, it is the same success.
 */
export async function finishRewrap(database: Database, accountId: string): Promise<RewrapResult> {
  const before = await readEncryption(database, accountId);
  if (before.deskKey === null) return { ok: false, reason: 'no_desk_key' };
  if (before.recipient === null) return { ok: true, state: before };
  const remaining = await ageKeysRemaining(database, accountId);
  if (remaining > 0) return { ok: false, reason: 'age_remains', remaining };
  await dbAll(
    database,
    sql`UPDATE ${table(database)} SET recipient = NULL WHERE account_id = ${accountId} RETURNING account_id`,
  );
  return { ok: true, state: await readEncryption(database, accountId) };
}

/** What the sync endpoint takes of an account in this mode (DESIGN.md §9.4): an account with a key of its own sends no plain content, and one being moved to it sends both. */
export const plainFor = (mode: EncryptionMode): 'check' | 'refuse' =>
  mode === 'personal' ? 'refuse' : 'check';

/** Whether a field is content (and so is sealed) rather than structure the server reads. */
const isContent = (name: string, tableName: (typeof TABLES)[number]) =>
  !(STRUCTURAL_FIELDS[tableName] ?? []).includes(name);

/**
 * How many rows of the account still have a field in the clear. **This is what lets a move finish:** the server cannot read the fields, but it can see which
 * are ciphertext, and a Desk with a plain one left is not yet the person's alone.
 */
export async function plainRemaining(database: Database, accountId: string): Promise<number> {
  let count = 0;
  for (const name of TABLES) {
    const rows = await dbAll<{ fields: string }>(
      database,
      sql`SELECT fields FROM ${tableOf(database, name)} WHERE owner_id = ${accountId} AND fields LIKE '%"v"%'`,
    );
    for (const row of rows) {
      const decoded = decodeFields(row.fields);
      if (
        decoded.ok &&
        Object.entries(decoded.value).some(
          ([field, value]) => 'v' in value && isContent(field, name),
        )
      )
        count += 1;
    }
  }
  return count;
}

export type FinishResult =
  | { readonly ok: true; readonly state: EncryptionState }
  | {
      readonly ok: false;
      readonly reason: 'not_moving' | 'plain_remains';
      readonly remaining?: number;
    };

/**
 * `moving` to `personal`, once nothing of the Desk is left in the clear, and not before (the conditional update holds only while it is still `moving`).
 * After it the server refuses plain content for the account (§9.4). Asked again when it is done, it is the same success.
 */
export async function finishMove(database: Database, accountId: string): Promise<FinishResult> {
  const before = await readEncryption(database, accountId);
  if (before.mode === 'personal') return { ok: true, state: before };
  if (before.mode !== 'moving') return { ok: false, reason: 'not_moving' };
  const remaining = await plainRemaining(database, accountId);
  if (remaining > 0) return { ok: false, reason: 'plain_remains', remaining };
  await dbAll(
    database,
    sql`UPDATE ${table(database)} SET encryption = 'personal'
        WHERE account_id = ${accountId} AND encryption = 'moving' RETURNING account_id`,
  );
  // A device that had not heard could write in the clear between the count and the switch. From the switch the server refuses that, so a second count is
  // final: if something got in, the move goes back to moving and the browser seals it.
  const late = await plainRemaining(database, accountId);
  if (late > 0) {
    await dbAll(
      database,
      sql`UPDATE ${table(database)} SET encryption = 'moving'
          WHERE account_id = ${accountId} AND encryption = 'personal' RETURNING account_id`,
    );
    return { ok: false, reason: 'plain_remains', remaining: late };
  }
  const state = await readEncryption(database, accountId);
  return state.mode === 'personal' ? { ok: true, state } : { ok: false, reason: 'not_moving' };
}
