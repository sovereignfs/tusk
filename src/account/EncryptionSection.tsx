'use client';

import { useKey } from '../screens/KeyContext';
import styles from './Account.module.css';

/**
 * Settings, Data, Encryption (DESIGN.md §9, §19, RFC 0001 §6): how the Desk is kept, in plain words, and whether this device opens it. **There is nothing to
 * turn on:** every Desk is sealed under the person's Tusk key, which their password (or Sovereign) opens. It says what that covers and what not, and never
 * calls it more than it is. Under the operator's mode (§9.5) the server seals the Desk itself until task 20.6, and it says so.
 */
export function EncryptionSection() {
  const key = useKey();
  return (
    <div className={styles.group}>
      <h2>Encryption</h2>
      <p>
        Only you can read your Desk, and only the people on a board can read it. A board made before
        this version can still be read by the server until it moves. Not yet audited.
      </p>
      {key.status === 'loading' ? <p className={styles.hint}>…</p> : null}
      {key.status === 'plain' && !key.available ? (
        <p className={styles.muted}>
          This server seals what it stores with a key of its own, and can read your data. Your Desk
          moves to your own key in a later version.
        </p>
      ) : null}
      {key.status === 'plain' && key.available ? (
        <p className={styles.muted}>
          Your Desk is still stored as plain text. It is sealed with your Tusk key once Tusk is
          unlocked on this device.
        </p>
      ) : null}
      {key.status === 'locked' ? (
        <p role="status">Your Desk is sealed, and opens on this device once Tusk is unlocked.</p>
      ) : null}
      {key.status === 'old-key' ? (
        <p role="status">
          Your Desk was sealed with a key of your own, before Tusk had one key for everything. Open
          your <a href="/desk">Desk</a> to give it that key once.
        </p>
      ) : null}
      {key.status === 'unlocked' ? (
        <>
          <p role="status">
            {key.moving
              ? 'Your Desk is being sealed with your Tusk key on this device.'
              : 'Your Desk is sealed with your Tusk key, and opens on this device.'}
          </p>
          {key.progress ? (
            <p role="status" aria-label="Sealing the Desk">
              Sealing:{' '}
              {key.progress.total > 0
                ? `${Math.min(key.progress.done, key.progress.total)} of ${key.progress.total}`
                : 'starting'}
              . It carries on if you close this page or lose the connection.
            </p>
          ) : null}
          <p className={styles.hint}>
            It stays on this device until you sign out. Your password opens it on another, and your
            recovery kit if you forget the password.
          </p>
        </>
      ) : null}
    </div>
  );
}
