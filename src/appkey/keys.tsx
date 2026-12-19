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
import { coreKeys } from './core-client';
import { keyFetch } from './key-fetch';
import { kitPath } from './paths';
import type { PageKeySource } from './source';
import { type Vault, tuskSharing, tuskVault } from './vault-client';

/**
 * The app key in the page (RFC 0001 §3.1): one interface over both ways an account gets it, core's release in suite mode or Tusk's vault standalone,
 * chosen by the server (`keySourceFor`) and handed down. **The key does not gate the screens:** the working copy keeps what the device has (DESIGN.md
 * §8), so Tusk works with no network, where the key cannot be opened (the SDK keeps it wrapped by the session's secret, which only the server holds).
 * A locked key is said (`KeyPrompt`) and never shows ciphertext. **A server that cannot be reached is not a locked key:** nothing is asked of the person,
 * and the key is opened when the server answers again.
 */
export type KeyState =
  | { readonly state: 'checking' }
  | { readonly state: 'open'; readonly key: CryptoKey }
  | { readonly state: 'locked' }
  /** The server could not be asked: tried again, and nothing asked of the person. */
  | { readonly state: 'unreachable' }
  /** No way to a key here: the offline shell, which has no server to ask, or an instance with no sign-in. */
  | { readonly state: 'none' };

export interface AppKey {
  readonly current: KeyState;
  readonly kind: PageKeySource['kind'] | undefined;
  /** Tusk's vault, standalone: what a password change wraps the keys for the new password with (`prepareChange`, `finishChange`). */
  readonly vault: Vault | undefined;
  /**
   * The SDK's sharing, in both modes: what hands a workspace's keys on to someone else and opens what was handed (`src/boards/hand-on.ts`). Core's keys in
   * suite mode; standalone, the same functions over the keys Tusk's vault keeps.
   */
  readonly sharing: ReturnType<typeof coreKeys> | undefined;
  /** Opens the key again: core's release (it leaves the page), or the password for the vault. Says whether it opened. */
  unlock(password?: string): Promise<boolean>;
  /** Forgets what this browser keeps of the key: at sign-out, and when the account is deleted. */
  forget(): Promise<void>;
  /** Tries again a key that was not opened because the server could not be reached. */
  retry(): void;
}

const NONE: AppKey = {
  current: { state: 'none' },
  kind: undefined,
  vault: undefined,
  sharing: undefined,
  unlock: async () => false,
  forget: async () => undefined,
  retry: () => undefined,
};

const AppKeyContext = createContext<AppKey>(NONE);

export function useAppKey(): AppKey {
  return useContext(AppKeyContext);
}

export function AppKeyProvider({
  source,
  children,
}: {
  source: PageKeySource | undefined;
  children: ReactNode;
}) {
  const [current, setCurrent] = useState<KeyState>(
    source ? { state: 'checking' } : { state: 'none' },
  );
  // Whether the last attempt was answered, which the SDK's "locked" does not say.
  const reached = useRef(true);
  const ways = useMemo(() => {
    if (!source) return undefined;
    const fetcher = keyFetch(() => (reached.current = false));
    if (source.kind === 'core')
      return { kind: source.kind, core: coreKeys(source, fetcher) } as const;
    return {
      kind: source.kind,
      vault: tuskVault(source.vaultId, fetcher),
      // The page's own address, which a server render has not: sharing is the browser's alone.
      sharing: typeof window === 'undefined' ? undefined : tuskSharing(window.location.origin),
      email: source.email,
    } as const;
    // The source is the server's for this page: compared by what it says, not by the object it came in.
  }, [JSON.stringify(source)]);
  const state = useRef(current.state);
  state.current = current.state;

  /** Takes what an attempt found: a key already open is not lost to a server that has gone away, and the same state again is no change. */
  const found = useCallback((next: KeyState) => {
    setCurrent((before) => {
      if (before.state === 'open' && next.state === 'unreachable') return before;
      return before.state === next.state && next.state !== 'open' ? before : next;
    });
  }, []);

  const open = useCallback(async (): Promise<boolean> => {
    if (!ways) return false;
    reached.current = true;
    const shut = (): KeyState => ({ state: reached.current ? 'locked' : 'unreachable' });
    try {
      const opened = ways.kind === 'core' ? await ways.core.open() : await ways.vault.open();
      found(opened.state === 'open' ? { state: 'open', key: opened.key } : shut());
      return opened.state === 'open';
    } catch {
      found(shut());
      return false;
    }
  }, [ways, found]);

  useEffect(() => {
    void open();
    // With no network the key cannot open: it is tried again when the network is back, and when the app is come back to (a weak signal gives no
    // `online`).
    const again = () => void open();
    const back = () => {
      if (state.current !== 'open' && document.visibilityState === 'visible') void open();
    };
    window.addEventListener('online', again);
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('online', again);
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [open]);

  const retry = useCallback(() => {
    if (state.current === 'unreachable') void open();
  }, [open]);

  const key = useMemo<AppKey>(
    () => ({
      current,
      kind: ways?.kind,
      vault: ways?.kind === 'vault' ? ways.vault : undefined,
      sharing: ways ? (ways.kind === 'core' ? ways.core : ways.sharing) : undefined,
      unlock: async (password) => {
        if (!ways) return false;
        const here = window.location.pathname + window.location.search;
        if (ways.kind === 'core') {
          // Core's release leaves the page and comes back to `/keys/return`, which brings the person back here.
          await ways.core.unlock(here);
          return false;
        }
        if (!password) return false;
        const derived = await ways.vault.derive(password, ways.email);
        const opened = await ways.vault.afterSignIn(derived.secret);
        if (opened === 'locked') return false;
        // Keys made just now, for an account from before they were, or a kit not kept yet: the kit first, then back here.
        if (opened === 'set-up' || (await ways.vault.kitPending())) {
          window.location.assign(kitPath(here));
          return true;
        }
        return open();
      },
      forget: async () => {
        if (!ways) return;
        await (ways.kind === 'core' ? ways.core.forget() : ways.vault.forget()).catch(
          () => undefined,
        );
        setCurrent({ state: 'locked' });
      },
      retry,
    }),
    [current, ways, open, retry],
  );

  return <AppKeyContext.Provider value={key}>{children}</AppKeyContext.Provider>;
}
