'use client';

import { useEffect, useState } from 'react';
import { formatKit } from '@sovereignfs/sdk/keys';
import { Alert, RecoveryKit } from '@sovereignfs/ui';
import { tuskVault } from './vault-client';

/**
 * The recovery kit, shown once (RFC 0001 §3.1): 32 random bytes made here, shown as the SDK writes them, and given their way into the keys only once the
 * person says they kept it. Nobody else can open what Tusk encrypts after a forgotten password without it, and it is never sent anywhere.
 */
export function KitScreen({ vaultId, next }: { vaultId: string; next: string }) {
  const [kit, setKit] = useState<{ bytes: Uint8Array; text: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [continuing, setContinuing] = useState(false);
  const done = () => window.location.assign(next);

  useEffect(() => {
    void (async () => {
      const vault = tuskVault(vaultId);
      if (!(await vault.kitPending().catch(() => false))) return done();
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      setKit({ bytes, text: await formatKit(bytes) });
    })();
    // Once, when the page opens: `done` and the vault are the same for the page's life.
  }, []);

  async function keep() {
    if (!kit) return;
    setContinuing(true);
    setProblem(null);
    if (await tuskVault(vaultId).keepKit(kit.bytes)) return done();
    setContinuing(false);
    setProblem('That could not be saved. Check your connection, and press Continue again.');
  }

  if (!kit) return null;
  return (
    <>
      <p>
        Tusk encrypts what you write so that only you, and the people you share it with, can read
        it. If you forget your password, this kit is the only way back to it.
      </p>
      {problem ? <Alert variant="error">{problem}</Alert> : null}
      <RecoveryKit
        kit={kit.text}
        instanceName="Tusk"
        onContinue={() => void keep()}
        continuing={continuing}
      />
    </>
  );
}
