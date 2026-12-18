import { accountRoute } from '@/src/access/route';
import { peopleKeysDeps } from '@/src/appkey/server/people';
import { theirKeys } from '@/src/workspaces/people-keys';

// Another person's public keys for Tusk (RFC 0001 §3.4, task 20.4 slice (c)): only for someone the signed-in person is handing a workspace's or a
// board's key to, or has one waiting from; anyone else is a 404. From core in suite mode and from Tusk's vault standalone. Nothing is written.
export const dynamic = 'force-dynamic';

export const GET = accountRoute(async ({ accountId, params }) =>
  theirKeys(
    accountId,
    typeof params.accountId === 'string' ? params.accountId : '',
    peopleKeysDeps(),
  ),
);
