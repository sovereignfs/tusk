import { removalAttributes, sessionCacheCookieNames } from '@sovereignfs/auth';
import type { Database as AuthStore } from '@sovereignfs/auth/database';
import { SESSION_COOKIES } from '../auth/cookie';
import type { Directory } from '../auth/directory';
import type { Database } from '../db/client';
import type { Limiter, Rule } from '../limits/rate';
import { readCapped } from '../sync/endpoint';
import { previewLeaving } from '../workspaces/person';
import { readConnection } from '../backup/connection';
import { deletePerson } from './people';

/**
 * `/api/account/delete` (DESIGN.md §22): what deleting the account would do, and doing it. **It asks for the password** (a stolen session cannot delete an
 * account), counted, and runs `People.deletePerson` for the session's account and no other. **An account that came in through Sovereign alone has no
 * password, so it asks for a session made in the last few minutes instead**: signing in again is the proof. The preview says which workspaces would pass to whom or be
 * deleted, and whether a backup repository is connected, which is left alone.
 */
export interface DeleteDeps {
  readonly database: Database;
  readonly authDatabase: AuthStore;
  readonly directory: Pick<Directory, 'profiles'>;
  readonly limiter: Limiter;
  readonly now: () => number;
  /** Whether this is the password of the account the request is for. */
  verify(request: Request, password: string): Promise<boolean>;
  /** Whether the account has a password to ask for. */
  hasPassword(accountId: string): Promise<boolean>;
  /** Whether the request's session was made recently enough to stand in for a password the account does not have. */
  fresh(request: Request): Promise<boolean>;
}

const RATE: Rule = { limit: 5, windowMs: 10 * 60_000 };

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });

export async function deletionPreview(accountId: string, deps: DeleteDeps): Promise<Response> {
  const workspaces = await previewLeaving(deps.database, deps.directory, accountId);
  const connection = await readConnection(deps.database, accountId);
  return json(200, {
    // Whether it asks for the password (or, for an account with none, a session made just now).
    password: await deps.hasPassword(accountId),
    workspaces: workspaces.map((each) => ({ name: each.name, to: each.to })),
    backup: connection ? connection.repository : null,
  });
}

/**
 * `POST { password }`: 204 when it is done; 400 for what is not a request; 403 for a password that is not this account's (`WRONG_PASSWORD`), or, for an account
 * with none, a session that is not recent (`SESSION_NOT_FRESH`); 429 when tried too often.
 */
export async function deleteAccount(
  request: Request,
  accountId: string,
  deps: DeleteDeps,
): Promise<Response> {
  const body = await readCapped(request, 1024);
  if (body === null) return json(413, { code: 'TOO_LARGE' });
  const taken = await deps.limiter.take(`delete-account:${accountId}`, RATE);
  if (!taken.ok)
    return json(
      429,
      { code: 'RATE_LIMITED' },
      { 'retry-after': String(Math.max(1, Math.ceil(taken.retryAfterMs / 1000))) },
    );
  let password: unknown;
  try {
    password = (JSON.parse(body) as { password?: unknown } | null)?.password;
  } catch {
    return json(400, { code: 'BAD_REQUEST' });
  }
  if (await deps.hasPassword(accountId)) {
    if (typeof password !== 'string' || password === '' || password.length > 1000)
      return json(400, { code: 'BAD_REQUEST' });
    if (!(await deps.verify(request, password))) return json(403, { code: 'WRONG_PASSWORD' });
  } else if (!(await deps.fresh(request))) {
    return json(403, { code: 'SESSION_NOT_FRESH' });
  }
  await deletePerson(deps, accountId);
  const headers = new Headers({ 'cache-control': 'no-store' });
  for (const cookie of cleared()) headers.append('set-cookie', cookie);
  return new Response(null, { status: 204, headers });
}

/**
 * The session's cookies, removed with the answer: the session is gone with the account, and a cookie left behind would be taken for one. In suite mode
 * it would also send the next page to core, which, still signed in, would make a new account at once (RFC 0001 §1).
 */
function cleared(): string[] {
  return [...SESSION_COOKIES, ...sessionCacheCookieNames()].map((name) => {
    const { secure, domain } = removalAttributes(name, undefined);
    return `${name}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}${domain ? `; Domain=${domain}` : ''}`;
  });
}
