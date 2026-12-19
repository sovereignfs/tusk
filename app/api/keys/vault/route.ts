import { vaultRoute } from '@sovereignfs/sdk/vault';
import { accountRoute } from '@/src/access/route';
import { authSettings } from '@/src/auth/server';
import { getVault } from '@/src/appkey/server/vault';

/**
 * Tusk's vault (RFC 0001 §3.1, sdk §9.5), for the page's `localVault`: `GET` the signed-in account's own wrapped keys, `POST` one change to them. The
 * account is the session's, never the request's, and nothing here opens anything. Standalone mode's alone: in suite mode the keys are core's, and
 * this answers 404.
 */
export const dynamic = 'force-dynamic';

async function handle(request: Request, accountId: string): Promise<Response> {
  const settings = authSettings();
  if (!settings?.local) return new Response(null, { status: 404 });
  return vaultRoute(await getVault(), { origin: new URL(settings.url).origin })(request, accountId);
}

export const GET = accountRoute(({ request, accountId }) => handle(request, accountId));
export const POST = accountRoute(({ request, accountId }) => handle(request, accountId));
