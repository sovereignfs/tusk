import { accountRoute } from '@/src/access/route';
import { getDatabase } from '@/src/db/boot';
import { getKeyLink } from '@/src/workspaces/key-records';

// A link to a workspace's or a board's keys (RFC 0001 §3.4, task 20.4 slice (c)), opened by the one person it was made for: the keyring wrapped under the
// link's secret, which only the link's fragment carries and which no browser sends. Found by the hash of its token. Nothing is written: keeping one's own
// record (`key.keep`) is what uses the link up.
export const dynamic = 'force-dynamic';

export const GET = accountRoute(async ({ accountId, params }) =>
  getKeyLink(accountId, await getDatabase(), typeof params.token === 'string' ? params.token : ''),
);
