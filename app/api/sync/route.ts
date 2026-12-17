import { accountRoute } from '@/src/access/route';
import { getDatabase } from '@/src/db/boot';
import { plainFor, readEncryption } from '@/src/encryption/state';
import { getConfig } from '@/src/config/current';
import { operatorOf } from '@/src/crypto/operator';
import { RateLimiter } from '@/src/limits/rate';
import { syncResponse } from '@/src/sync/endpoint';

// The one door nearly every write comes through (DESIGN.md §8.3). The wrapper has found the session and checked `Origin`; the account it hands over
// is the only owner there is.
export const dynamic = 'force-dynamic';

export const POST = accountRoute(async ({ request, accountId }) => {
  const database = await getDatabase();
  // A sealed account sends no plain content, and none is kept (DESIGN.md §9.4). One being moved sends both, until it is done. A list key
  // in the old form comes only from a Desk still moving off its age key (RFC 0001 §7.2).
  const { mode, recipient } = await readEncryption(database, accountId);
  const operator = operatorOf(getConfig());
  return syncResponse(request, accountId, {
    database,
    plain: plainFor(mode),
    ageKeys: recipient !== null,
    ...(operator ? { operator } : {}),
    limiter: new RateLimiter(database),
    now: Date.now,
  });
});
