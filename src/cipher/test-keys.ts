import type { Database } from '../db/client';
import { finishMove, keepDeskKey } from '../encryption/state';
import { newDeskKey } from './desk-key';

/**
 * A person's keys for a test (RFC 0001 §3.2): an app key, as the vault or core gives it, and a Desk key made under it, as the first device makes one. **For
 * tests only.**
 */
export interface TestKeys {
  readonly appKey: CryptoKey;
  readonly deskKey: CryptoKey;
  /** The Desk key wrapped under the app key, as the server keeps it. */
  readonly wrapped: string;
}

export async function testKeys(accountId: string): Promise<TestKeys> {
  const appKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  const { key, wrapped } = await newDeskKey(appKey, accountId);
  return { appKey, deskKey: key, wrapped };
}

/** An account whose Desk is sealed from the start, as an empty Desk is once its first device has made the key: kept, then finished at once. */
export async function sealFromStart(
  database: Database,
  accountId: string,
  keys: TestKeys,
): Promise<void> {
  const kept = await keepDeskKey(database, accountId, keys.wrapped, 1);
  if (!kept.ok) throw new Error(`the Desk key was not kept: ${kept.reason}`);
  const finished = await finishMove(database, accountId);
  if (!finished.ok) throw new Error(`the move did not finish: ${finished.reason}`);
}
