import type { AppKeys, MyKeys, OpenedIdentity, PersonKeys } from '@sovereignfs/sdk/keys';
import {
  handOnDocument,
  packGrant,
  unpackGrant,
  unwrapHanded,
  wrapHanded,
} from '../cipher/hand-on';
import { type KeyScope, type Keyring, latestEpoch } from '../cipher/keyring';

/**
 * **Keys handed on through core, in the background** (RFC 0001 §3.4, task 20.4 slice (c)), suite mode's. Every member's open Tusk does it, so that someone
 * added is let in as soon as anyone who holds the key opens Tusk (decided with the owner, 2026-12-17). One pass:
 *
 * 1. **What was handed to this person is kept.** Each grant waiting for them is opened with the SDK's `openShared`, which checks the sharer's signature
 *    against the sharer's keys from core, and the keyring is kept as their own record (`keep`, `key.keep`), which uses the grant up.
 * 2. **Who is waiting is handed the key.** For each person who can read a container this person holds the key of and has none, their keys are asked of
 *    core, checked (`checkPerson`), and a fresh hand-over key is shared to them with the keyring under it (`key.grant`).
 *
 * Someone who has not opened Tusk yet has no keys at core: they are left waiting, and the next pass tries again. A person whose keys changed is not handed
 * anything, nor anything of theirs opened, until this person says to go on with them (`trustChanged`, not here). Nothing in a pass is ever shown as an
 * error: what fails is tried again at the next.
 */
export interface HandOnDeps {
  readonly accountId: string;
  /** The SDK's keys in the page, for this app at this core. */
  readonly keys: AppKeys;
  /** This person's app key, open. */
  readonly appKey: CryptoKey;
  readonly fetch: typeof fetch;
  /** The keyrings this person holds. */
  ringOf(scope: KeyScope, scopeId: string): Keyring | undefined;
  /** Keeps a keyring as this person's own record, and holds it from now on. Says whether the server took it. */
  keep(scope: KeyScope, scopeId: string, ring: Keyring): Promise<boolean>;
  /** Sends one operation through `POST /api/ops`. Says whether it was applied. */
  send(op: Record<string, unknown>): Promise<boolean>;
}

export interface HandOnResult {
  readonly kept: number;
  readonly handed: number;
}

interface Content {
  grants: {
    scope: KeyScope;
    scopeId: string;
    fromAccountId: string;
    epoch: number;
    record: string;
  }[];
  waiting: { scope: KeyScope; scopeId: string; accountId: string }[];
}

const NOTHING: HandOnResult = { kept: 0, handed: 0 };

async function read<T>(fetcher: typeof fetch, path: string): Promise<T | undefined> {
  try {
    const reply = await fetcher(path, { cache: 'no-store' });
    return reply.ok ? ((await reply.json()) as T) : undefined;
  } catch {
    return undefined;
  }
}

export async function handOn(deps: HandOnDeps): Promise<HandOnResult> {
  const content = await read<Content>(deps.fetch, '/api/keys/content');
  if (!content || (content.grants.length === 0 && content.waiting.length === 0)) return NOTHING;

  const mine = await read<{ keys: MyKeys }>(deps.fetch, '/api/keys/core/me');
  if (!mine) return NOTHING;
  const opened = await deps.keys.identity(deps.appKey, mine.keys);
  if (!opened.ok) return NOTHING;
  const identity: OpenedIdentity = opened.identity;

  // Each person's keys are asked of core once a pass, and checked once.
  const people = new Map<string, Awaited<ReturnType<AppKeys['checkPerson']>> | undefined>();
  const person = async (accountId: string) => {
    if (!people.has(accountId)) {
      const found = await read<{ sub: string; keys: PersonKeys }>(
        deps.fetch,
        `/api/keys/core/people/${encodeURIComponent(accountId)}`,
      );
      people.set(accountId, found ? await deps.keys.checkPerson(found.keys) : undefined);
    }
    const checked = people.get(accountId);
    return checked?.ok ? checked.person : undefined;
  };

  let kept = 0;
  for (const grant of content.grants) {
    const from = await person(grant.fromAccountId);
    if (!from) continue;
    const holder = { accountId: deps.accountId, scope: grant.scope, scopeId: grant.scopeId };
    let handOver: Uint8Array | undefined;
    try {
      const { shared, ring } = unpackGrant(grant.record);
      handOver = await deps.keys.openShared({
        record: shared,
        documentId: handOnDocument(grant.scope, grant.scopeId),
        me: { sub: mine.keys.sub },
        from,
        identity,
      });
      const keyring = await unwrapHanded(ring, handOver, holder);
      if (await deps.keep(grant.scope, grant.scopeId, keyring)) kept += 1;
    } catch {
      // A grant that does not open for this person, from this sharer, is not theirs: it stays until it is replaced or its container goes.
    } finally {
      handOver?.fill(0);
    }
  }

  let handed = 0;
  for (const waiting of content.waiting) {
    const ring = deps.ringOf(waiting.scope, waiting.scopeId);
    if (!ring) continue;
    const to = await person(waiting.accountId);
    if (!to) continue;
    const handOver = deps.keys.newDocumentKey();
    try {
      const shared = await deps.keys.share({
        documentKey: handOver,
        documentId: handOnDocument(waiting.scope, waiting.scopeId),
        to,
        identity,
      });
      const wrapped = await wrapHanded(ring, handOver, {
        accountId: waiting.accountId,
        scope: waiting.scope,
        scopeId: waiting.scopeId,
      });
      if (
        await deps.send({
          op: 'key.grant',
          scope: waiting.scope,
          scopeId: waiting.scopeId,
          accountId: waiting.accountId,
          epoch: latestEpoch(ring),
          record: packGrant(shared, wrapped),
        })
      )
        handed += 1;
    } catch {
      // Tried again at the next pass.
    } finally {
      handOver.fill(0);
    }
  }
  return { kept, handed };
}
