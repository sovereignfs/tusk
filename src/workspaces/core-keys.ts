import {
  CoreApiError,
  CoreUnavailableError,
  NotAuthenticatedError,
  NotSupportedError,
  SessionEndedError,
  type Sovereign,
} from '@sovereignfs/sdk';
import type { Database as AuthDatabase } from '@sovereignfs/auth/database';
import type { Database } from '../db/client';
import { subOfAccount } from '../sovereign/identity';
import { grantsFor, waitingFor } from './key-records';

/**
 * **People's keys from core** (RFC 0001 §3.4, task 20.4 slice (c)), suite mode's: what a browser needs to hand a workspace's or a board's keys on through
 * core, asked of core's Core API as the signed-in person (`keys` scope, with the refresh token kept sealed by `sdkTokenStore`).
 *
 * - `GET /api/keys/core/me`: the person's own keys for Tusk, their private keys wrapped under their app key, which the server does not have.
 * - `GET /api/keys/core/people/<accountId>`: another person's public keys, **only for someone the caller is handing a key to or has one waiting from**:
 *   a person waiting for a key the caller holds (`waitingFor`), or the sharer of a grant waiting for the caller (`grantsFor`). Anyone else is a 404, as is
 *   someone who has not opened Tusk yet, so the route is not a way to find out who has.
 *
 * Nothing in either is a secret to the browser: public keys, and private keys sealed to the person. Where no core is set, both are 404.
 */
export interface CoreKeysDeps {
  sovereign(): Sovereign | undefined;
  authStore(): Promise<AuthDatabase>;
  database(): Promise<Database>;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

const NOT_FOUND = () => json({ error: 'not_found' }, 404);

/** What a failure of core's means to the browser: 404 nothing to give, 409 sign in through core again, 503 core cannot be reached now. */
function failure(error: unknown): Response {
  if (error instanceof CoreApiError && error.status === 404) return NOT_FOUND();
  if (error instanceof NotSupportedError) return NOT_FOUND();
  if (error instanceof SessionEndedError || error instanceof NotAuthenticatedError)
    return json({ error: 'sign_in_again' }, 409);
  if (error instanceof CoreUnavailableError || error instanceof CoreApiError)
    return json({ error: 'unavailable' }, 503);
  throw error;
}

/** `GET /api/keys/core/me`. */
export async function myCoreKeys(accountId: string, deps: CoreKeysDeps): Promise<Response> {
  const sovereign = deps.sovereign();
  if (!sovereign) return NOT_FOUND();
  const sub = await subOfAccount(await deps.authStore(), accountId);
  if (!sub) return NOT_FOUND();
  try {
    return json({ keys: await sovereign.as({ sub }).keys.me() });
  } catch (error) {
    return failure(error);
  }
}

/** `GET /api/keys/core/people/<accountId>`. */
export async function theirCoreKeys(
  accountId: string,
  other: string,
  deps: CoreKeysDeps,
  now: number = Date.now(),
): Promise<Response> {
  const sovereign = deps.sovereign();
  if (!sovereign || other === accountId) return NOT_FOUND();
  const database = await deps.database();
  const related =
    (await waitingFor(database, accountId, now)).some((each) => each.accountId === other) ||
    (await grantsFor(database, accountId)).some((each) => each.fromAccountId === other);
  if (!related) return NOT_FOUND();
  const authStore = await deps.authStore();
  const [mine, theirs] = [
    await subOfAccount(authStore, accountId),
    await subOfAccount(authStore, other),
  ];
  if (!mine || !theirs) return NOT_FOUND();
  try {
    return json({ sub: theirs, keys: await sovereign.as({ sub: mine }).keys.person(theirs) });
  } catch (error) {
    return failure(error);
  }
}
