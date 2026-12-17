import { accountRoute } from '@/src/access/route';
import { sovereignClient } from '@/src/auth/server';
import { getAuthStore, getDatabase } from '@/src/db/boot';
import { theirCoreKeys } from '@/src/workspaces/core-keys';

// Another person's public keys for Tusk, asked of core as the signed-in person (RFC 0001 §3.4, task 20.4 slice (c)): only for someone they are handing a
// workspace's or a board's key to, or have one waiting from; anyone else is a 404. Suite mode only. Nothing is written.
export const dynamic = 'force-dynamic';

export const GET = accountRoute(async ({ accountId, params }) =>
  theirCoreKeys(accountId, typeof params.accountId === 'string' ? params.accountId : '', {
    sovereign: sovereignClient,
    authStore: getAuthStore,
    database: getDatabase,
  }),
);
