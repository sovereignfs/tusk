import { AppVault } from '@sovereignfs/sdk/vault';
import type { Database as AuthStore } from '@sovereignfs/auth/database';
import { getAuthStore } from '../../db/boot';

/**
 * Tusk's own vault (RFC 0001 §3.1, sdk §9.5), for standalone mode: the SDK's `AppVault` in the auth store, where its tables already are
 * (`src/auth/migrate.ts`), keeping each account's keys wrapped and opening none of them. Its records are bound to the account's id, the vault's `sub`,
 * and to `CLIENT_ID`, the manifest's prefix. Its id is the salt of the sign-in value too (`/api/sign-in-salt`), so a password opens both.
 */
export const CLIENT_ID = 'tusk';

const vaults = new WeakMap<AuthStore, AppVault>();

export function vaultOf(store: AuthStore): AppVault {
  let vault = vaults.get(store);
  if (!vault) vaults.set(store, (vault = new AppVault(store)));
  return vault;
}

export async function getVault(): Promise<AppVault> {
  return vaultOf(await getAuthStore());
}
