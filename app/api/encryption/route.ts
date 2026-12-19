import { accountRoute } from '@/src/access/route';
import { getDatabase } from '@/src/db/boot';
import { RateLimiter } from '@/src/limits/rate';
import { type EncryptionDeps, encryptionStatus } from '@/src/encryption/endpoint';

// How the Desk is stored, and its Desk key, wrapped under the app key (DESIGN.md §9.1). The account is the session's; nothing that opens anything is held.
export const dynamic = 'force-dynamic';

async function deps(): Promise<EncryptionDeps> {
  const database = await getDatabase();
  return {
    database,
    limiter: new RateLimiter(database),
    now: Date.now,
  };
}

export const GET = accountRoute(async ({ accountId }) => encryptionStatus(accountId, await deps()));
