'use client';

import { useState } from 'react';
import { Alert, Button, Textarea } from '@sovereignfs/ui';
import { useKey } from './KeyContext';
import styles from './UnlockKey.module.css';

export const KEY_PROBLEMS: Record<string, string> = {
  empty: 'Choose a key file, or paste the key.',
  not_a_key: 'That does not look like an age key. It begins AGE-SECRET-KEY-1 and has no typos.',
  unsupported: 'That is a post-quantum key, which Tusk never took. Use the key you saved.',
  several: 'That has more than one key in it. Use a file or a paste with just the one.',
  wrong_key:
    'That is a key, but it is not the one this Desk was set up with. Try the key you saved when you set it up.',
  failed: 'That could not be done. Try again.',
};

/**
 * Shown in place of the Desk when it was sealed with an age key of the person's own, before Tusk had one key for everything (RFC 0001 §7.2), and this device
 * did not keep that key: **no data of those lists is displayed,** only what is needed to give it. It is asked for **once**: the Desk's lists are then sealed
 * with the person's Tusk key, and the old key is not needed again, nor kept. Boards and the Inbox are not the Desk's, and are reached as always.
 */
export function UnlockKey() {
  const key = useKey();
  const [paste, setPaste] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  async function unlock(text: string) {
    setWorking(true);
    setProblem(null);
    const result = await key.unlockOld(text);
    if (result !== 'ok') setProblem(KEY_PROBLEMS[result] ?? KEY_PROBLEMS.failed ?? '');
    setWorking(false);
  }

  return (
    <section className={styles.offer} aria-label="Unlock your Desk">
      <h2>Your Desk needs its old key, once</h2>
      <p>
        Your Desk was sealed with a key of your own, before Tusk kept one key for everything. Give
        it that key once, the file you saved or the key pasted, and your Desk moves to your Tusk
        key. After that it opens wherever you sign in, and the old key is not needed. Your boards
        and Inbox do not need it.
      </p>
      {problem ? <Alert variant="error">{problem}</Alert> : null}
      <input
        type="file"
        aria-label="Key file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void file.text().then((text) => void unlock(text));
        }}
      />
      <Textarea
        aria-label="Or paste the key"
        rows={3}
        value={paste}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => setPaste(event.target.value)}
      />
      <div className={styles.row}>
        <Button disabled={working || paste.trim() === ''} onClick={() => void unlock(paste)}>
          Unlock
        </Button>
      </div>
    </section>
  );
}
