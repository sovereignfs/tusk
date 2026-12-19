'use client';

import { Alert, Button } from '@sovereignfs/ui';
import { useContentKeys } from '../boards/content-keys';
import styles from './ChangedKeys.module.css';

/**
 * **Someone's keys changed** (RFC 0001 §3.4, sdk §9.4): their account's signing key is not the one this browser saw for them before. That is usually an
 * account reset, and it is also what someone pretending to be them would look like, so nothing is handed to them, and nothing they hand on is taken,
 * until the person says to trust the new keys. Not now asks again the next time a page loads.
 */
export function ChangedKeys() {
  const { changed, trust, dismiss } = useContentKeys();
  if (changed.length === 0) return null;
  return (
    <div className={styles.notices}>
      {changed.map((person) => {
        const who = person.name || 'Someone you share with';
        return (
          <Alert key={person.accountId} variant="warning" heading={`${who}’s keys have changed`}>
            <p>
              This usually means they reset their account. It is also what someone pretending to be
              them would look like, so Tusk shares nothing new with them until you say so. If you
              are not sure, ask them.
            </p>
            <div className={styles.actions}>
              <Button size="sm" onClick={() => void trust(person.accountId)}>
                Trust the new keys
              </Button>
              <Button size="sm" variant="secondary" onClick={() => dismiss(person.accountId)}>
                Not now
              </Button>
            </div>
          </Alert>
        );
      })}
    </div>
  );
}
