import { accountRoute } from '@/src/access/route';
import { getDatabase } from '@/src/db/boot';
import { getKeyRecords } from '@/src/workspaces/key-records';

// The signed-in person's records of the workspace and board keys they hold (RFC 0001 §3.3), each wrapped under their own app key, which the server does not
// have. The account is the session's, and the statement names it and the containers it can reach. Nothing is written.
export const dynamic = 'force-dynamic';

export const GET = accountRoute(async ({ accountId }) =>
  getKeyRecords(accountId, await getDatabase()),
);
