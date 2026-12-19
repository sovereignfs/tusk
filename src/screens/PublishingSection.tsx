'use client';

import { useCallback, useEffect, useState } from 'react';
import type { BoardStore } from '../boards/store';
import { useContentKeys, useOpen } from '../boards/content-keys';
import { publishSealed } from '../cipher/publication';
import { Alert, Button, ConfirmDialog, Input } from '@sovereignfs/ui';
import type { BoardRow } from '../workspaces/format';
import styles from './BoardScreen.module.css';

const SECRET = /^[A-Za-z0-9_-]{43}$/;

/**
 * The address a token is published at, on this server: a sealed board's ends with its link's secret after `#` (task 20.5), given here already opened.
 * `undefined` for a sealed board whose secret this person cannot open yet.
 */
export const addressOf = (token: string, secret: string | null = null): string | undefined => {
  const base = `${window.location.origin}/p/${token}`;
  if (secret === null) return base;
  return SECRET.test(secret) ? `${base}#${secret}` : undefined;
};

/**
 * Publishing, in a board's Share dialog (DESIGN.md §14.6): for its owners, an address that anyone can open without signing in, read-only and showing the
 * work and no people. **Unpublishing takes the address away for good**: publishing again makes a different one, and the dialog says so before it does.
 */
export function PublishingSection({ board, store }: { board: BoardRow; store: BoardStore }) {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [secret, setSecret] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const { ringOf } = useContentKeys();
  const open = useOpen();
  const [copied, setCopied] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  const read = useCallback(async () => {
    try {
      const reply = await fetch(`/api/boards/${board.id}/publication`, { cache: 'no-store' });
      if (!reply.ok) return;
      // A sealed board's secret is opened with its key here, as any value of the board is.
      const read = await open(
        (await reply.json()) as { token: string | null; secret: string | null },
      );
      setSecret(read.secret);
      setToken(read.token);
    } catch {
      // Offline: what was read stays.
    }
  }, [board.id, open]);
  useEffect(() => {
    void read();
  }, [read]);

  async function act(op: 'board.publish' | 'board.unpublish') {
    setBusy(true);
    setRefused(false);
    // A sealed board is published with its keyring wrapped under a fresh secret, made here; one this person holds no key of cannot be (RFC 0001 §5).
    const ring = ringOf('board', board.id);
    if (op === 'board.publish' && ring) {
      const made = await publishSealed(ring, board.id);
      const ok = await store.perform({
        op,
        id: board.id,
        secret: made.sealedSecret,
        keyring: made.keyring,
      });
      if (!ok) setRefused(true);
    } else if (!(await store.perform({ op, id: board.id })) && op === 'board.publish') {
      setRefused(true);
    }
    await read();
    setBusy(false);
  }

  async function copy() {
    const address = token ? addressOf(token, secret) : undefined;
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // The field below can be selected by hand.
    }
  }

  return (
    <section aria-label="Publishing">
      <h3 className={styles.sectionTitle}>Publishing</h3>
      {token === undefined ? (
        <p className={styles.muted}>Reading…</p>
      ) : token === null ? (
        <>
          <p className={styles.muted}>
            Give this board an address that anyone can open, signed in or not. It is read-only and
            shows the cards, labels, due dates and checklists, and none of the people, comments or
            activity.
          </p>
          <Button
            variant="secondary"
            loading={busy}
            disabled={board.archived}
            onClick={() => void act('board.publish')}
          >
            Publish board
          </Button>
          {refused ? (
            <Alert variant="error">
              This board could not be published. If it is sealed, it can be published once its key
              has reached this device.
            </Alert>
          ) : null}
        </>
      ) : (
        <>
          <Alert variant="info">Anyone with this address can read this board.</Alert>
          <div className={styles.pickRow}>
            <Input
              aria-label="Public address"
              readOnly
              value={addressOf(token, secret) ?? 'Waiting for its key'}
              onFocus={(event) => event.currentTarget.select()}
            />
            <Button variant="secondary" onClick={() => void copy()}>
              {copied ? 'Copied' : 'Copy link'}
            </Button>
            <Button variant="secondary" loading={busy} onClick={() => setAsking(true)}>
              Unpublish
            </Button>
          </div>
        </>
      )}
      {asking ? (
        <ConfirmDialog
          open
          onClose={() => setAsking(false)}
          title="Unpublish this board?"
          message={
            <>
              The address stops working at once and cannot come back. Publishing it again makes a
              different one.
            </>
          }
          confirmLabel="Unpublish"
          destructive
          onConfirm={() => {
            setAsking(false);
            void act('board.unpublish');
          }}
        />
      ) : null}
    </section>
  );
}
