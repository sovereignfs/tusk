import { accountRoute } from '@/src/access/route';
import { sovereignClient } from '@/src/auth/server';
import { getAuthStore, getDatabase } from '@/src/db/boot';
import { myCoreKeys } from '@/src/workspaces/core-keys';

// The signed-in person's own keys for Tusk, asked of core as them (RFC 0001 §3.4, task 20.4 slice (c)): their public keys, and their private keys wrapped
// under their app key, which the server does not have. Suite mode only; a 404 where no core is set. Nothing is written.
export const dynamic = 'force-dynamic';

export const GET = accountRoute(async ({ accountId }) =>
  myCoreKeys(accountId, {
    sovereign: sovereignClient,
    authStore: getAuthStore,
    database: getDatabase,
  }),
);
