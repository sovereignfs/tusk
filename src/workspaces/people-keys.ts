import {
  CoreApiError,
  CoreUnavailableError,
  NotAuthenticatedError,
  NotSupportedError,
  SessionEndedError,
  type Sovereign,
} from '@sovereignfs/sdk';
import type { MyKeys, PersonKeys } from '@sovereignfs/sdk/keys';
import type { AppVault } from '@sovereignfs/sdk/vault';
import type { Database as AuthDatabase } from '@sovereignfs/auth/database';
import type { Database } from '../db/client';
import { authDirectory } from '../auth/directory';
import { subOfAccount } from '../sovereign/identity';
import { grantsFor, waitingFor } from './key-records';

/**
 * **People's keys for Tusk** (RFC 0001 §3.4, task 20.4 slice (c)): what a browser needs to hand a workspace's or a board's keys on to someone else, and to
 * open what was handed to it. Each person's keys are a signed identity: a receiving and a signing key pair, the private halves wrapped under their app key,
 * which the server does not have, and the public halves signed with their account's signing key. They come from where the person's app key comes from:
 *
 * - **Suite mode**, from core's Core API, asked as the signed-in person (`keys` scope, with the refresh token `sdkTokenStore` keeps sealed).
 * - **Standalone**, from Tusk's own vault (`AppVault`), which made them as core does when the person first signed in (decided with the owner,
 *   2026-12-18, RFC 0001 amendment 2): the same hand-over runs in both modes, and nobody sends anybody a link.
 *
 * - `GET /api/keys/me`: the person's own keys.
 * - `GET /api/keys/people/<accountId>`: another person's public keys, **only for someone the caller is handing a key to or has one waiting from**: a
 *   person waiting for a key the caller holds (`waitingFor`), or the sharer of a grant waiting for the caller (`grantsFor`). Anyone else is a 404, as is
 *   someone who has no keys yet, so the route is not a way to find out who has opened Tusk.
 */
export type KeySource =
  | { readonly kind: 'core'; readonly sovereign: Sovereign }
  | { readonly kind: 'vault'; readonly vault: AppVault; readonly clientId: string };

export interface PeopleKeysDeps {
  /** Where people's keys come from on this instance, or nothing where it has no sign-in. */
  source(): Promise<KeySource | undefined>;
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

/** A person's keys in Tusk's vault, in the form core's Core API gives them: their `sub` there is their account id. */
async function fromVault(
  vault: AppVault,
  clientId: string,
  sub: string,
): Promise<MyKeys | undefined> {
  const [app, { account }] = [await vault.app(sub, clientId), await vault.read(sub)];
  if (!app || !account) return undefined;
  const identity = JSON.parse(app.identity) as {
    receive: { publicKey: string; privateKey: MyKeys['wrapped']['receive'] };
    sign: { publicKey: string; privateKey: MyKeys['wrapped']['sign'] };
  };
  return {
    sub,
    receivingKey: identity.receive.publicKey,
    signingKey: identity.sign.publicKey,
    signature: app.signature,
    accountSigningKey: account.signingPublic,
    wrapped: { receive: identity.receive.privateKey, sign: identity.sign.privateKey },
  };
}

/** The keys' `sub` for an account: core's, or the account id itself in the vault. */
async function subFor(source: KeySource, authStore: AuthDatabase, accountId: string) {
  return source.kind === 'core' ? subOfAccount(authStore, accountId) : accountId;
}

/** `GET /api/keys/me`. */
export async function myKeys(accountId: string, deps: PeopleKeysDeps): Promise<Response> {
  const source = await deps.source();
  if (!source) return NOT_FOUND();
  const sub = await subFor(source, await deps.authStore(), accountId);
  if (!sub) return NOT_FOUND();
  if (source.kind === 'vault') {
    const keys = await fromVault(source.vault, source.clientId, sub);
    return keys ? json({ keys }) : NOT_FOUND();
  }
  try {
    return json({ keys: await source.sovereign.as({ sub }).keys.me() });
  } catch (error) {
    return failure(error);
  }
}

/** `GET /api/keys/people/<accountId>`. */
export async function theirKeys(
  accountId: string,
  other: string,
  deps: PeopleKeysDeps,
  now: number = Date.now(),
): Promise<Response> {
  if (other === accountId) return NOT_FOUND();
  const source = await deps.source();
  if (!source) return NOT_FOUND();
  const database = await deps.database();
  const related =
    (await waitingFor(database, accountId, now)).some((each) => each.accountId === other) ||
    (await grantsFor(database, accountId)).some((each) => each.fromAccountId === other);
  if (!related) return NOT_FOUND();
  const authStore = await deps.authStore();
  const [mine, theirs] = [
    await subFor(source, authStore, accountId),
    await subFor(source, authStore, other),
  ];
  if (!mine || !theirs) return NOT_FOUND();
  // Their name, which the asker already sees beside them in the workspace: what says whose keys changed, if they did (`ChangedKeys.tsx`).
  const name = (await authDirectory(authStore).profiles([other])).get(other)?.name ?? '';
  if (source.kind === 'vault') {
    const keys = await fromVault(source.vault, source.clientId, theirs);
    if (!keys) return NOT_FOUND();
    const { wrapped: _private, ...publicKeys } = keys;
    const person: PersonKeys = publicKeys;
    return json({ sub: theirs, name, keys: person });
  }
  try {
    return json({
      sub: theirs,
      name,
      keys: await source.sovereign.as({ sub: mine }).keys.person(theirs),
    });
  } catch (error) {
    return failure(error);
  }
}
