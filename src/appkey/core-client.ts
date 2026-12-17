'use client';

import { appKeys } from '@sovereignfs/sdk/keys';
import { KEY_SECRET_PATH } from './paths';
import type { CoreKeySettings } from './source';

/**
 * The app key from core (RFC 0001 §3.1, sdk §9.3), suite mode's: `appKeys` with core's address, Tusk's client id at core and the key return address
 * as the manifest registers it, all handed to the page by the server (`keySourceFor`), and the package's route for the session's secret.
 */
export function coreKeys(settings: CoreKeySettings, fetcher?: typeof fetch) {
  return appKeys({
    core: settings.core,
    clientId: settings.clientId,
    returnTo: settings.returnTo,
    ...(fetcher ? { fetch: fetcher } : {}),
    secretPath: KEY_SECRET_PATH,
  });
}
