'use client';

import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAppKey } from '../appkey/keys';
import { newDeskKey, openDeskKey } from '../cipher/desk-key';
import { keepDeskKey, loadDeskKey } from '../cipher/vault';
import { type Progress, moveToKey } from '../local/migrate';
import { DeskCipher, cipherOf } from '../local/seal';
import { useSync } from '../sync/react';

/**
 * The Desk's keys on this device (DESIGN.md §9, RFC 0001 §3.2, §7). **Every Desk is sealed under the person's Desk key,** which the server keeps wrapped under
 * their app key and this device keeps, as a key that cannot be read back, until sign-out (`src/cipher/vault.ts`), so that the Desk opens offline.
 *
 * - **`plain`**: a Desk from before, not moved yet (the app key has not been open on this device since). It is shown as it is.
 * - **`locked`**: the Desk is sealed, and this device has no Desk key: it opens when the app key does (`KeyPrompt`). **The Desk shows nothing** meanwhile;
 *   boards and the Inbox are not the Desk's and show as they do.
 * - **`unlocked`**: the Desk opens on this device.
 *
 * With the app key open, the first device makes the Desk key and a plain Desk moves to it. It is resumable, and read from the working copy each time. The server's word is kept on
 * the device, so that an offline start knows the same.
 */
export type KeyStatus = 'loading' | 'plain' | 'locked' | 'unlocked';

export interface KeyApi {
  readonly status: KeyStatus;
  /** Whether the Desk is sealed (or being moved to its key), whether or not this device can open it: what hides the Desk meanwhile. */
  readonly sealed: boolean;
  /** Whether the Desk is being moved to its key: some of it may still be in the clear until a device that has the key has sealed it. */
  readonly moving: boolean;
  /** How far this device has got in sealing the Desk, while it is doing it. */
  readonly progress: Progress | null;
  /** What opens the Desk's list keys on this device, while it is unlocked: for opening a sealed file of the same Desk. */
  readonly cipher: DeskCipher | undefined;
}

interface Server {
  mode: 'none' | 'moving' | 'personal';
  deskKey: string | null;
}

const cacheKey = (accountId: string) => `tusk.key.${accountId}`;

function readCache(accountId: string): Server | undefined {
  try {
    const raw = localStorage.getItem(cacheKey(accountId));
    const parsed = raw ? (JSON.parse(raw) as Partial<Server>) : undefined;
    // What a version before the Desk key kept has no `deskKey`: it is asked again, not believed.
    return parsed && 'deskKey' in parsed ? (parsed as Server) : undefined;
  } catch {
    return undefined;
  }
}
function writeCache(accountId: string, server: Server) {
  try {
    localStorage.setItem(cacheKey(accountId), JSON.stringify(server));
  } catch {
    // A device that will not keep it asks the server each time.
  }
}

const Context = createContext<KeyApi | null>(null);

/** A key situation of nothing: for a place that has no provider, which asks for nothing. */
const NONE: KeyApi = {
  status: 'plain',
  sealed: false,
  moving: false,
  progress: null,
  cipher: undefined,
};

export function useKey(): KeyApi {
  return useContext(Context) ?? NONE;
}

const RETRY_MS = 15_000;

export function KeyProvider({ accountId, children }: { accountId: string; children: ReactNode }) {
  const client = useSync();
  const appKey = useAppKey();
  const opened = appKey.current.state === 'open' ? appKey.current.key : undefined;
  const [server, setServer] = useState<Server | undefined>(() => undefined);
  const [deskKey, setDeskKey] = useState<CryptoKey | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [attempt, setAttempt] = useState(0);
  const serverRef = useRef<Server | undefined>(undefined);
  const lastAsked = useRef(0);

  const known = useCallback(
    (answered: Server) => {
      serverRef.current = answered;
      lastAsked.current = Date.now();
      writeCache(accountId, answered);
      setServer(answered);
    },
    [accountId],
  );

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const reply = await fetch('/api/encryption', { cache: 'no-store' });
      if (!reply.ok) throw new Error('not ok');
      known((await reply.json()) as Server);
    } catch {
      // Offline, or the server is unwell: what this device last knew. With nothing known it does not guess that the Desk is plain: it stays undecided and
      // asks again, so that a failed request is never taken for an answer.
      const cached = readCache(accountId);
      if (cached) {
        serverRef.current = cached;
        setServer(cached);
      } else setTimeout(() => void refresh(), 3000);
    }
  }, [accountId, known]);

  // What this device has, before the server answers: the Desk key it kept, and what it last knew.
  useEffect(() => {
    let stop = false;
    void (async () => {
      const cached = readCache(accountId);
      if (cached && !stop) {
        serverRef.current = cached;
        setServer((have) => have ?? cached);
      }
      const kept = await loadDeskKey(accountId);
      if (stop) return;
      setDeskKey(kept);
      setLoaded(true);
    })();
    void refresh();
    return () => {
      stop = true;
    };
  }, [accountId, refresh]);

  // With the app key open: the Desk key from the server, or, on the first device, a new one, which a plain Desk then moves to.
  useEffect(() => {
    if (!loaded || !opened || !server || deskKey) return undefined;
    let stop = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      try {
        let wrapped = server.deskKey;
        let key: CryptoKey | undefined;
        if (wrapped === null) {
          const made = await newDeskKey(opened, accountId);
          const reply = await fetch('/api/encryption/begin', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ deskKey: made.wrapped }),
          });
          const body = (await reply.json().catch(() => ({}))) as Partial<Server> & {
            code?: string;
          };
          if (reply.ok) key = made.key;
          // Another device made it first: its key is the Desk's.
          else if (reply.status === 409 && typeof body.deskKey === 'string') wrapped = body.deskKey;
          else throw new Error('not kept');
          if (!stop && body.mode !== undefined) known(body as Server);
        }
        if (!key && wrapped !== null) key = await openDeskKey(wrapped, opened, accountId);
        if (stop || !key) return;
        await keepDeskKey(accountId, key);
        setDeskKey(key);
      } catch {
        // No network, most likely, or a Desk key that this app key does not open (which is a fault, and is never guessed past): tried again.
        if (!stop) retry = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
      }
    })();
    return () => {
      stop = true;
      if (retry) clearTimeout(retry);
    };
  }, [accountId, attempt, deskKey, known, loaded, opened, server]);

  // The working copy seals and opens with the Desk key from here on (DESIGN.md §9.2).
  const cipher = useMemo(() => (deskKey ? new DeskCipher(deskKey) : undefined), [deskKey]);
  // A layout effect, so that the client has the cipher before any screen's own effect sees the Desk unlocked and commits: React runs a child's effects
  // before its parent's, and a screen that committed first would write in the clear.
  useLayoutEffect(() => {
    client.setCipher(cipher);
  }, [cipher, client]);

  // A device that has the Desk key seals what is still in the clear while the Desk is moving, and asks the server to finish when nothing is (DESIGN.md §9.3).
  // It is read from the working copy each time, so closing the tab or losing the network only stops it, and the next start picks it up.
  const moving = loaded && server?.mode === 'moving' && cipher !== undefined;
  useEffect(() => {
    if (!moving) return undefined;
    let stop = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    setProgress({ done: 0, total: 0 });
    moveToKey(client, {
      onProgress: (each) => !stop && setProgress(each),
      stopped: () => stop,
      finish: async () => {
        const reply = await fetch('/api/encryption/finish', { method: 'POST' });
        if (reply.ok) return 'done';
        const body = (await reply.json().catch(() => ({}))) as {
          code?: string;
          remaining?: number;
        };
        return body.code === 'PLAIN_REMAINS' ? { plainRemains: body.remaining ?? 0 } : 'not_moving';
      },
    })
      .then(async (result) => {
        if (stop) return;
        if (result === 'done') await refresh();
        else retry = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
        setProgress(null);
      })
      .catch(() => {
        // No network, most likely: what is sealed is kept, and it is tried again.
        if (!stop) retry = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
        setProgress(null);
      });
    return () => {
      stop = true;
      if (retry) clearTimeout(retry);
    };
  }, [attempt, client, moving, refresh]);

  // Before a sync sends anything, this device finds out whether the Desk moved while it was away. With the key it seals what it had made in the clear;
  // without it, it holds that back, and the Desk shows the lock, so that nothing is lost and nothing is sent in the clear to a Desk that takes none.
  useEffect(() => {
    client.setGate(async () => {
      if (Date.now() - lastAsked.current > 20_000) await refresh();
      const mode = serverRef.current?.mode;
      if (mode === undefined || mode === 'none') return true;
      if (cipherOf(client.db)) {
        // The lists' keys are learned first, without sending anything; then what was made in the clear is sealed. What cannot be is not sent.
        if (await client.hasPlainWaiting()) {
          await client.sync({ pullOnly: true });
          await client.resealOutbox();
        }
      }
      return mode !== 'personal' || !(await client.hasPlainWaiting());
    });
    return () => client.setGate(undefined);
  }, [client, refresh]);

  const api = useMemo<KeyApi>(() => {
    const sealed = server !== undefined && (server.mode !== 'none' || server.deskKey !== null);
    const status: KeyStatus =
      !loaded || (server === undefined && deskKey === undefined)
        ? 'loading'
        : !sealed && deskKey === undefined
          ? 'plain'
          : deskKey === undefined
            ? 'locked'
            : 'unlocked';
    return { status, sealed, moving: server?.mode === 'moving', progress, cipher };
  }, [cipher, deskKey, loaded, progress, server]);

  return <Context.Provider value={api}>{children}</Context.Provider>;
}
