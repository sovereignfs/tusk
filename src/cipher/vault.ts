import { type DBSchema, type IDBPDatabase, deleteDB, openDB } from 'idb';
import { forgetWake } from '../reminders/wake';

/**
 * Where a device keeps a person's **Desk key** (`desk-key.ts`) so that their Desk opens offline: IndexedDB, **one record per account, in a database of its
 * own** (apart from the working copy, so that the copy can be emptied without opening the key again, and the key can be forgotten without emptying the copy),
 * until sign-out. It is a browser key that **cannot be read back**, which every browser stores. **Never a place the server or a service worker can read**,
 * and never `localStorage`. A service worker is given the Desk's *list keys* only when the person chose a reminder that names a card on this device, in a place
 * of its own that this forgets with the key (`src/reminders/wake.ts`).
 *
 * An older version kept an age key here, in `identity`; it is no longer read (task 20.6), and what is left of it is deleted at sign-out.
 */
interface VaultSchema extends DBSchema {
  identity: { key: string; value: unknown };
  desk: { key: string; value: CryptoKey };
}

const NAME = 'tusk-vault';

const open = (): Promise<IDBPDatabase<VaultSchema>> =>
  openDB<VaultSchema>(NAME, 2, {
    upgrade(db, from) {
      if (from < 1) db.createObjectStore('identity');
      if (from < 2) db.createObjectStore('desk');
    },
  });

/** Keeps the account's Desk key on this device. */
export async function keepDeskKey(accountId: string, key: CryptoKey): Promise<void> {
  const db = await open();
  try {
    await db.put('desk', key, accountId);
  } finally {
    db.close();
  }
}

/** The account's Desk key on this device, or nothing. A record the platform did not keep as a key is the same as none: the key is opened again. */
export async function loadDeskKey(accountId: string): Promise<CryptoKey | undefined> {
  const db = await open();
  try {
    const key = await db.get('desk', accountId);
    return key instanceof CryptoKey ? key : undefined;
  } catch {
    return undefined;
  } finally {
    db.close();
  }
}

/**
 * Forgets the account's keys on this device: at sign-out, and when the account is deleted. **What the service worker was given to name a card in a reminder
 * goes with them** (`src/reminders/wake.ts`).
 */
export async function forgetKey(accountId: string): Promise<void> {
  const db = await open();
  try {
    await db.delete('desk', accountId);
    await db.delete('identity', accountId);
  } finally {
    db.close();
  }
  await forgetWake();
}

/** Removes the vault itself, for a test. */
export const deleteVault = (): Promise<void> => deleteDB(NAME);
