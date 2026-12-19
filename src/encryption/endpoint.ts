import type { Database } from '../db/client';
import type { Limiter, Rule } from '../limits/rate';
import { readCapped } from '../sync/endpoint';
import { type EncryptionState, finishMove, keepDeskKey, readEncryption } from './state';

/**
 * `/api/encryption` (DESIGN.md §9, RFC 0001 §3.2, §7): how a person's Desk is stored, keeping their Desk key, and finishing its move. The account is the
 * session's. **What comes in is the Desk key wrapped under the app key, which the server cannot open,** and what goes out is the state; nothing that opens
 * anything is in a request here.
 */
export interface EncryptionDeps {
  readonly database: Database;
  readonly limiter: Limiter;
  readonly now: () => number;
}

const RATE: Rule = { limit: 20, windowMs: 60_000 };
const BODY_BYTES = 512;

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });

function shown(state: EncryptionState) {
  return { mode: state.mode, deskKey: state.deskKey };
}

export async function encryptionStatus(accountId: string, deps: EncryptionDeps): Promise<Response> {
  return json(200, shown(await readEncryption(deps.database, accountId)));
}

async function counted(accountId: string, deps: EncryptionDeps): Promise<Response | undefined> {
  const taken = await deps.limiter.take(`encryption:${accountId}`, RATE);
  if (taken.ok) return undefined;
  return json(
    429,
    { code: 'RATE_LIMITED' },
    { 'retry-after': String(Math.max(1, Math.ceil(taken.retryAfterMs / 1000))) },
  );
}

/**
 * `POST { deskKey }`: keeps the Desk key a device made, wrapped under the app key, and a plain Desk starts to move. 200 with the state; 400 for what is not a
 * wrapped Desk key; 409 `ALREADY_SET_UP` with the state when another device's came first, which is the one to use.
 */
export async function encryptionBegin(
  request: Request,
  accountId: string,
  deps: EncryptionDeps,
): Promise<Response> {
  const body = await readCapped(request, BODY_BYTES);
  if (body === null) return json(413, { code: 'TOO_LARGE' });
  const limited = await counted(accountId, deps);
  if (limited) return limited;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return json(400, { code: 'BAD_REQUEST' });
  }
  const deskKey = (parsed as { deskKey?: unknown } | null)?.deskKey;
  if (typeof deskKey !== 'string') return json(400, { code: 'BAD_REQUEST' });
  const result = await keepDeskKey(deps.database, accountId, deskKey, deps.now());
  if (result.ok) return json(200, shown(result.state));
  return result.reason === 'invalid'
    ? json(400, { code: 'BAD_REQUEST' })
    : json(409, { code: 'ALREADY_SET_UP', ...shown(result.state) });
}

/**
 * `POST`: the move is finished, if nothing is left in the clear. 200 with the state; 409 `NOT_MOVING` where there is no move; 409 `PLAIN_REMAINS` with how
 * many rows still have something in the clear, which the browser seals and asks again.
 */
export async function encryptionFinish(accountId: string, deps: EncryptionDeps): Promise<Response> {
  const limited = await counted(accountId, deps);
  if (limited) return limited;
  const result = await finishMove(deps.database, accountId);
  if (result.ok) return json(200, shown(result.state));
  return result.reason === 'plain_remains'
    ? json(409, { code: 'PLAIN_REMAINS', remaining: result.remaining ?? 0 })
    : json(409, { code: 'NOT_MOVING' });
}
