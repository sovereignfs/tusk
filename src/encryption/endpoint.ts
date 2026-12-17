import type { Database } from '../db/client';
import type { Limiter, Rule } from '../limits/rate';
import { readCapped } from '../sync/endpoint';
import {
  type EncryptionState,
  finishMove,
  finishRewrap,
  keepDeskKey,
  readEncryption,
} from './state';

/**
 * `/api/encryption` (DESIGN.md §9, RFC 0001 §3.2, §7): how a person's Desk is stored, keeping their Desk key, and finishing its move. The account is the
 * session's. **What comes in is the Desk key wrapped under the app key, which the server cannot open,** and what goes out is the state; nothing that opens
 * anything is in a request here. In operator-key mode (`TUSK_DB_ENCRYPTION=on`, §9.5) the Desk stays sealed by the server until task 20.6, and keeping a
 * Desk key is refused.
 */
export interface EncryptionDeps {
  readonly database: Database;
  readonly limiter: Limiter;
  readonly now: () => number;
  /** `TUSK_DB_ENCRYPTION=on`: the operator manages encryption, and the Desk does not move to the person's keys yet. */
  readonly operatorEncryption: boolean;
}

const RATE: Rule = { limit: 20, windowMs: 60_000 };
const BODY_BYTES = 512;

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });

function shown(state: EncryptionState, deps: EncryptionDeps) {
  return {
    mode: state.mode,
    deskKey: state.deskKey,
    // Whether some of the Desk's list keys are still wrapped to an age key, and so the person's age key is needed once (§7.2), and its public part, which
    // a key the person gives is checked against before it is used.
    age: state.recipient !== null,
    recipient: state.recipient,
    // Whether the Desk moves to the person's keys on this server (not yet in the operator's mode).
    available: !deps.operatorEncryption,
  };
}

export async function encryptionStatus(accountId: string, deps: EncryptionDeps): Promise<Response> {
  return json(200, shown(await readEncryption(deps.database, accountId), deps));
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
 * wrapped Desk key; 409 `ALREADY_SET_UP` with the state when another device's came first, which is the one to use; 403 in operator-key mode.
 */
export async function encryptionBegin(
  request: Request,
  accountId: string,
  deps: EncryptionDeps,
): Promise<Response> {
  if (deps.operatorEncryption) return json(403, { code: 'NOT_AVAILABLE' });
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
  if (result.ok) return json(200, shown(result.state, deps));
  return result.reason === 'invalid'
    ? json(400, { code: 'BAD_REQUEST' })
    : json(409, { code: 'ALREADY_SET_UP', ...shown(result.state, deps) });
}

/**
 * `POST`: the move is finished, if nothing is left in the clear. 200 with the state; 409 `NOT_MOVING` where there is no move; 409 `PLAIN_REMAINS` with how
 * many rows still have something in the clear, which the browser seals and asks again.
 */
export async function encryptionFinish(accountId: string, deps: EncryptionDeps): Promise<Response> {
  if (deps.operatorEncryption) return json(403, { code: 'NOT_AVAILABLE' });
  const limited = await counted(accountId, deps);
  if (limited) return limited;
  const result = await finishMove(deps.database, accountId);
  if (result.ok) return json(200, shown(result.state, deps));
  return result.reason === 'plain_remains'
    ? json(409, { code: 'PLAIN_REMAINS', remaining: result.remaining ?? 0 })
    : json(409, { code: 'NOT_MOVING' });
}

/**
 * `POST`: a Desk of the old kind is off its age key, if no list key is wrapped to it any more (RFC 0001 §7.2). 200 with the state; 409 `AGE_REMAINS` with how
 * many lists still are, which the browser wraps again and asks again; 409 `NO_DESK_KEY` before there is a Desk key.
 */
export async function encryptionRewrapped(
  accountId: string,
  deps: EncryptionDeps,
): Promise<Response> {
  if (deps.operatorEncryption) return json(403, { code: 'NOT_AVAILABLE' });
  const limited = await counted(accountId, deps);
  if (limited) return limited;
  const result = await finishRewrap(deps.database, accountId);
  if (result.ok) return json(200, shown(result.state, deps));
  return result.reason === 'age_remains'
    ? json(409, { code: 'AGE_REMAINS', remaining: result.remaining })
    : json(409, { code: 'NO_DESK_KEY' });
}
