import { redirect } from 'next/navigation';
import { safeReturnTo } from '@sovereignfs/auth';
import { AuthShell } from '@/src/auth/screens/AuthShell';
import { authSettings } from '@/src/auth/server';
import { requireAccount } from '@/src/auth/session';
import { getVault } from '@/src/appkey/server/vault';
import { KitScreen } from '@/src/appkey/KitScreen';

// The recovery kit, once, after the keys are made (RFC 0001 §3.1). Standalone mode's alone: in suite mode the kit is core's, and this sends the
// person on.
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Your recovery kit' };

export default async function KitPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  await requireAccount();
  const next = safeReturnTo((await searchParams).next);
  if (!authSettings()?.local) redirect(next);
  return (
    <AuthShell title="Keep your recovery kit">
      <KitScreen vaultId={await (await getVault()).vaultId()} next={next} />
    </AuthShell>
  );
}
