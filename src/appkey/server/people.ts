import { sovereignClient, authSettings } from '../../auth/server';
import { getAuthStore, getDatabase } from '../../db/boot';
import type { KeySource, PeopleKeysDeps } from '../../workspaces/people-keys';
import { CLIENT_ID, getVault } from './vault';

/**
 * Where people's keys come from on this instance (RFC 0001 §3.4): core in suite mode, Tusk's own vault standalone, and nowhere with no sign-in. What
 * `/api/keys/me` and `/api/keys/people/<accountId>` are handed.
 */
export async function keySource(): Promise<KeySource | undefined> {
  const sovereign = sovereignClient();
  if (sovereign) return { kind: 'core', sovereign };
  if (authSettings()?.local) return { kind: 'vault', vault: await getVault(), clientId: CLIENT_ID };
  return undefined;
}

export const peopleKeysDeps = (): PeopleKeysDeps => ({
  source: keySource,
  authStore: getAuthStore,
  database: getDatabase,
});
