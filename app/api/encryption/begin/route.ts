import { accountRoute } from '@/src/access/route';
import { getConfig } from '@/src/config/current';
import { getDatabase } from '@/src/db/boot';
import { RateLimiter } from '@/src/limits/rate';
import { encryptionBegin } from '@/src/encryption/endpoint';

// Keeping the person's Desk key, wrapped under their app key; a plain Desk starts to move (RFC 0001 §3.2, §7.1).
export const dynamic = 'force-dynamic';

export const POST = accountRoute(async ({ request, accountId }) => {
  const database = await getDatabase();
  return encryptionBegin(request, accountId, {
    database,
    limiter: new RateLimiter(database),
    now: Date.now,
    operatorEncryption: getConfig().operatorEncryption,
  });
});
