'use client';

import { appKeys } from '@sovereignfs/sdk/keys';
import { localVault } from '@sovereignfs/sdk/local-vault';
import { KEY_SECRET_PATH } from './paths';

/**
 * Tusk's vault in the page (RFC 0001 §3.1, sdk §9.5), standalone mode's: `localVault` over Tusk's own routes. Its id is the sign-in value's salt, so
 * the password a person signs in with is the one that opens their keys; the password is derived here and never sent.
 */
export const CLIENT_ID = 'tusk';

export type Vault = ReturnType<typeof localVault>;

/**
 * The SDK's sharing in the page, standalone (RFC 0001 §3.4, amendment 2): `checkPerson`, `share` and `openShared` need no core, only people's keys, which
 * Tusk's own server gives from its vault (`/api/keys/people/<accountId>`). The address is this instance's own: nothing here is released by core, so
 * nothing is ever sent to it.
 */
export function tuskSharing(origin: string) {
  return appKeys({ core: origin, clientId: CLIENT_ID, returnTo: `${origin}/keys/return` });
}

export function tuskVault(vaultId: string, fetcher?: typeof fetch): Vault {
  return localVault({
    ...(fetcher ? { fetch: fetcher } : {}),
    clientId: CLIENT_ID,
    vaultId,
    path: '/api/keys/vault',
    secretPath: KEY_SECRET_PATH,
  });
}
