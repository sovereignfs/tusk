import { redirect } from 'next/navigation';
import { AuthShell } from '@/src/auth/screens/AuthShell';
import { requireAccount } from '@/src/auth/session';
import { keySourceFor } from '@/src/appkey/server/source';
import { KeyReturn } from '@/src/appkey/KeyReturn';

// The key return address (`encryption.return` in the manifest, RFC 0001 §3.1): core sends the person back here with Tusk's key, sealed to this
// browser, in the address's fragment, which the server never sees. Suite mode's alone.
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Unlocking' };

export default async function KeyReturnPage() {
  await requireAccount();
  // Core's address and Tusk's client there: nothing of the person is needed for them.
  const source = await keySourceFor('');
  if (source?.kind !== 'core') redirect('/');
  return (
    <AuthShell title="Unlocking">
      <KeyReturn core={source.core} clientId={source.clientId} returnTo={source.returnTo} />
    </AuthShell>
  );
}
