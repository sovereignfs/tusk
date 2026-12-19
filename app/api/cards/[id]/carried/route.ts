import { uuid } from '@/src/access/parse';
import { accountRoute } from '@/src/access/route';
import { getDatabase } from '@/src/db/boot';
import { carriedFor } from '@/src/workspaces/carry';

// What of a card moved or copied is still sealed for where it was (task 20.4), for an editor of its board to seal anew (`card.reseal`). A card on a board
// they do not edit, never there, or not an id is the same 404.
export const dynamic = 'force-dynamic';

export const GET = accountRoute(async ({ accountId, params }) => {
  const id = uuid(params.id);
  const carried = id.ok ? await carriedFor(await getDatabase(), accountId, id.value) : undefined;
  if (!carried) return new Response(null, { status: 404 });
  return new Response(JSON.stringify(carried), {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
});
