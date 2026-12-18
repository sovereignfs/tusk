import { accountRoute } from '@/src/access/route';
import { peopleKeysDeps } from '@/src/appkey/server/people';
import { myKeys } from '@/src/workspaces/people-keys';

// The signed-in person's own keys for Tusk (RFC 0001 §3.4, task 20.4 slice (c)), from core in suite mode and from Tusk's vault standalone: their public
// keys, and their private keys wrapped under their app key, which the server does not have. Nothing is written.
export const dynamic = 'force-dynamic';

export const GET = accountRoute(async ({ accountId }) => myKeys(accountId, peopleKeysDeps()));
