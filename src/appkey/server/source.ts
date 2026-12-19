import { authSettings } from '../../auth/server';
import type { PageKeySource } from '../source';
import { getVault } from './vault';

/**
 * Where an account's app key comes from (RFC 0001 §3.1), decided by the instance's mode, which is the account's too (§1): **standalone, Tusk's own
 * vault**, opened in the page with the password; **suite mode, core's key release**, which sends the person back to `/keys/return`. What the page needs
 * is handed to it for each request, never built into it. Nothing here is a secret: the vault's id is the sign-in value's salt, and core's address and
 * Tusk's client id at core are in the manifest.
 */
export async function keySourceFor(email: string): Promise<PageKeySource | undefined> {
  const settings = authSettings();
  if (!settings) return undefined;
  if (settings.sovereign)
    return {
      kind: 'core',
      core: settings.sovereign.issuer,
      clientId: settings.sovereign.clientId,
      returnTo: `${settings.url.replace(/\/+$/, '')}/keys/return`,
    };
  if (!settings.local) return undefined;
  return { kind: 'vault', vaultId: await (await getVault()).vaultId(), email };
}
