'use client';

import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAppKey } from '../appkey/keys';
import {
  type KeyScope,
  type Keyring,
  latestEpoch,
  newKeyring,
  unwrapKeyring,
  wrapKeyring,
} from '../cipher/keyring';
import { type RingOf, hasSealed, maskTree, openTree } from '../cipher/open-tree';
import { type ChangedPerson, handOn } from './hand-on';
import type { NewKey } from '../workspaces/keys';

/**
 * **The keys of the workspaces and boards a person holds, in the page** (RFC 0001 §3.3, task 20.4): their records, read from `GET /api/keys/content` once
 * the app key is open and opened with it, **held in memory and never on the device**, as boards are (§14.7). A new workspace or board gets its key here, in
 * the browser of the person who makes it, with their record of it for the create to carry.
 *
 * `SEAL_NEW` is whether a new workspace or board is sealed: **on since task 20.5**, which moved publishing, export, import and backup to the browser.
 * It is off only where this person has no app key open (an instance whose server seals for itself, or a key not yet open), and then a new workspace or
 * board is made as before. Existing ones stay as they are until task 20.6 moves them.
 */
export const SEAL_NEW = true;

interface ContentKeys {
  /** The records have been read and opened, or there is nothing to read them with (no app key, or an instance whose server seals for itself). */
  ready: boolean;
  /** Whether a workspace or a board made now is sealed. */
  sealing: boolean;
  ringOf: RingOf;
  /** Moves on when a keyring is added, so that what was opened before it can be opened again. */
  version: number;
  /** A fresh key for a container about to be made: its keyring is held from now on, and its record is what the create carries. */
  newKey(scope: KeyScope, scopeId: string): Promise<NewKey | undefined>;
  /** Keeps a keyring handed to this person as their own record (`key.keep`), and holds it from now on. Says whether the server took it. */
  keep(scope: KeyScope, scopeId: string, ring: Keyring): Promise<boolean>;
  /**
   * The keyring in one of this person's records, as an export or a backup carries it (task 20.5), opened with their app key; `undefined` if it is not
   * theirs, or their key is not open here. It is not held: a file's container may be gone, or be someone else's now.
   */
  fromRecord(scope: KeyScope, scopeId: string, record: string): Promise<Keyring | undefined>;
  /** People whose keys changed, whom nothing is handed to until this person trusts their new keys (`ChangedKeys.tsx`). */
  changed: readonly ChangedPerson[];
  /** Remembers a person's new keys, as this person said to, and hands on again at once. */
  trust(accountId: string): Promise<void>;
  /** Not now: asked again on the next load of a page, not before. */
  dismiss(accountId: string): void;
}

/** How often a page hands keys on, and takes what was handed to it, while it is open (both modes; task 20.4 slice (c)). */
const HAND_ON_MS = 60_000;

async function sendOp(op: Record<string, unknown>): Promise<boolean> {
  try {
    const reply = await fetch('/api/ops', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ opId: crypto.randomUUID(), ...op }),
    });
    return reply.ok && ((await reply.json()) as { status?: string }).status === 'applied';
  } catch {
    return false;
  }
}

const Context = createContext<ContentKeys | null>(null);
const at = (scope: KeyScope, scopeId: string) => `${scope}:${scopeId}`;

export function ContentKeysProvider({
  accountId,
  children,
}: {
  accountId: string;
  children: ReactNode;
}) {
  const { current, sharing } = useAppKey();
  const appKey = current.state === 'open' ? current.key : undefined;
  const rings = useRef(new Map<string, Keyring>());
  const [version, setVersion] = useState(0);
  const [ready, setReady] = useState(false);
  const [changed, setChanged] = useState<readonly ChangedPerson[]>([]);
  const dismissed = useRef(new Set<string>());
  // The pass, for a trust to run again at once.
  const passNow = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (!appKey) {
      setReady(current.state !== 'checking');
      return undefined;
    }
    let stop = false;
    void (async () => {
      try {
        const reply = await fetch('/api/keys/content', { cache: 'no-store' });
        if (!reply.ok) return;
        const { records } = (await reply.json()) as {
          records: { scope: KeyScope; scopeId: string; record: string }[];
        };
        for (const each of records) {
          try {
            const ring = await unwrapKeyring(each.record, appKey, {
              accountId,
              scope: each.scope,
              scopeId: each.scopeId,
            });
            rings.current.set(at(each.scope, each.scopeId), ring);
          } catch {
            // A record that does not open with this app key is not this person's to read: what it seals stays waiting.
          }
        }
        if (!stop) setVersion((n) => n + 1);
      } catch {
        // No connection: boards need one anyway, and the records are read again with the next app key.
      } finally {
        if (!stop) setReady(true);
      }
    })();
    return () => {
      stop = true;
    };
  }, [accountId, appKey, current.state]);

  const ringOf = useCallback<RingOf>(
    (scope, scopeId) => rings.current.get(at(scope, scopeId)),
    // The rings are read through the ref; `version` makes a new function when they change, for what depends on it.
    [version],
  );

  const newKey = useCallback(
    async (scope: KeyScope, scopeId: string): Promise<NewKey | undefined> => {
      if (!appKey) return undefined;
      const ring = newKeyring();
      const record = await wrapKeyring(ring, appKey, { accountId, scope, scopeId });
      rings.current.set(at(scope, scopeId), ring);
      setVersion((n) => n + 1);
      return { epoch: 1, record };
    },
    [accountId, appKey],
  );

  const fromRecord = useCallback(
    async (scope: KeyScope, scopeId: string, record: string): Promise<Keyring | undefined> => {
      if (!appKey) return undefined;
      try {
        return await unwrapKeyring(record, appKey, { accountId, scope, scopeId });
      } catch {
        return undefined;
      }
    },
    [accountId, appKey],
  );

  const keep = useCallback(
    async (scope: KeyScope, scopeId: string, ring: Keyring): Promise<boolean> => {
      if (!appKey) return false;
      const epoch = latestEpoch(ring);
      const record = await wrapKeyring(ring, appKey, { accountId, scope, scopeId });
      if (!(await sendOp({ op: 'key.keep', scope, scopeId, epoch, record }))) return false;
      rings.current.set(at(scope, scopeId), ring);
      setVersion((n) => n + 1);
      return true;
    },
    [accountId, appKey],
  );

  const rotate = useCallback(
    async (
      scope: KeyScope,
      scopeId: string,
      ring: Keyring,
      publication?: string,
    ): Promise<boolean> => {
      if (!appKey) return false;
      const epoch = latestEpoch(ring);
      const record = await wrapKeyring(ring, appKey, { accountId, scope, scopeId });
      const op = { op: 'key.rotate', scope, scopeId, epoch, record };
      if (!(await sendOp(publication === undefined ? op : { ...op, publication }))) return false;
      rings.current.set(at(scope, scopeId), ring);
      setVersion((n) => n + 1);
      return true;
    },
    [accountId, appKey],
  );

  // Keys handed on, and taken, in the background, in both modes, once the records are read (`hand-on.ts`). One pass at a time.
  useEffect(() => {
    if (!appKey || !sharing || !ready) return undefined;
    let running = false;
    const pass = () => {
      if (running || document.visibilityState !== 'visible') return;
      running = true;
      void handOn({
        accountId,
        keys: sharing,
        appKey,
        fetch: (input, init) => fetch(input, init),
        ringOf: (scope, scopeId) => rings.current.get(at(scope, scopeId)),
        keep,
        rotate,
        send: sendOp,
      })
        .then((result) =>
          setChanged(result.changed.filter((each) => !dismissed.current.has(each.accountId))),
        )
        .catch(() => undefined)
        .finally(() => {
          running = false;
        });
    };
    passNow.current = pass;
    pass();
    const timer = window.setInterval(pass, HAND_ON_MS);
    document.addEventListener('visibilitychange', pass);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', pass);
    };
  }, [accountId, appKey, keep, ready, rotate, sharing]);

  const trust = useCallback(
    async (accountId: string) => {
      const person = changed.find((each) => each.accountId === accountId);
      if (!person || !sharing) return;
      await sharing.trustChanged(person.keys);
      setChanged((before) => before.filter((each) => each.accountId !== accountId));
      passNow.current();
    },
    [changed, sharing],
  );
  const dismiss = useCallback((accountId: string) => {
    dismissed.current.add(accountId);
    setChanged((before) => before.filter((each) => each.accountId !== accountId));
  }, []);

  const value = useMemo(
    () => ({
      ready,
      sealing: SEAL_NEW && appKey !== undefined,
      ringOf,
      version,
      newKey,
      keep,
      fromRecord,
      changed,
      trust,
      dismiss,
    }),
    [appKey, changed, dismiss, fromRecord, keep, newKey, ready, ringOf, trust, version],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useContentKeys(): ContentKeys {
  const value = useContext(Context);
  if (!value) throw new Error('useContentKeys needs ContentKeysProvider');
  return value;
}

/** Opens what the server sent with the keys this person holds: for a read a screen makes itself. */
export function useOpen(): <T>(value: T) => Promise<T> {
  const { ringOf } = useContentKeys();
  return useCallback(
    async <T,>(value: T): Promise<T> =>
      hasSealed(value) ? (await openTree(value, ringOf)).value : value,
    [ringOf],
  );
}

/**
 * `value`, which the server rendered, opened: as it is when nothing in it is sealed, and otherwise shown as waiting at once and opened in a moment, and again
 * when a key arrives. For what a page is given by the server (a board, a card).
 */
export function useOpened<T>(value: T): { value: T; ready: boolean } {
  const { ringOf } = useContentKeys();
  const sealed = useMemo(() => hasSealed(value), [value]);
  const masked = useMemo(() => (sealed ? maskTree(value) : value), [sealed, value]);
  // What was opened, from which value and **with which keys**: a key that arrives makes it not ready until it has been opened with that key too, so that
  // what takes its fields once (a card's dialog) is never given what was opened before the key came.
  const [opened, setOpened] = useState<{ from: T; with: RingOf; value: T } | undefined>(undefined);
  useEffect(() => {
    if (!sealed) return undefined;
    let stop = false;
    void openTree(value, ringOf).then((result) => {
      if (!stop) setOpened({ from: value, with: ringOf, value: result.value });
    });
    return () => {
      stop = true;
    };
  }, [ringOf, sealed, value]);
  if (!sealed) return { value, ready: true };
  return opened && opened.from === value && opened.with === ringOf
    ? { value: opened.value, ready: true }
    : { value: masked, ready: false };
}
