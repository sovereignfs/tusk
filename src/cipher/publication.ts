import { fromBase64Url, toBase64Url } from './base64';
import { openContent, sealContent } from './content';
import { CipherError } from './errors';
import { unwrapHanded, wrapHanded } from './hand-on';
import { type Keyring, latestEpoch } from './keyring';

/**
 * **A sealed board, published** (RFC 0001 §5, task 20.5): anyone with the address reads it, and the server that serves it cannot. The address is
 * `/p/<token>#<secret>`: the secret is 32 fresh bytes, after `#`, which a browser never sends to a server.
 *
 * The publication keeps two things, both made here: **the board's keyring wrapped under the secret** (`keyring`), which the visitor's browser opens with
 * the secret from the address, and **the secret sealed under the board's key** (`secret`), so that whoever reads the board can make the address again and,
 * when the board's key moves on, wrap the new keyring under the same secret (`key.rotate`'s `publication`). The keyring is wrapped as a hand-over is
 * (`hand-on.ts`), bound to this board and to the publication, which no account can be.
 */

const SECRET_BYTES = 32;
/** The holder a publication's keyring is bound to: `@` is in no account's id. */
const PUBLICATION = '@publication';

const holderOf = (boardId: string) =>
  ({ accountId: PUBLICATION, scope: 'board', scopeId: boardId }) as const;

const targetOf = (boardId: string) =>
  ({
    scope: 'board',
    scopeId: boardId,
    table: 'publication',
    row: boardId,
    column: 'secret',
  }) as const;

const secretBytes = (secret: string): Uint8Array<ArrayBuffer> => {
  const bytes = fromBase64Url(secret);
  if (!bytes || bytes.length !== SECRET_BYTES) throw new CipherError('malformed');
  return bytes;
};

/** What `board.publish` carries for a sealed board, and the secret its address ends with. */
export async function publishSealed(
  ring: Keyring,
  boardId: string,
): Promise<{ secret: string; sealedSecret: string; keyring: string }> {
  const bytes = crypto.getRandomValues(new Uint8Array(SECRET_BYTES));
  const secret = toBase64Url(bytes);
  return {
    secret,
    sealedSecret: await sealContent(ring, latestEpoch(ring), targetOf(boardId), secret),
    keyring: await wrapHanded(ring, bytes, holderOf(boardId)),
  };
}

/** The secret a publication's sealed secret holds, opened with the board's keyring: what its address ends with. */
export async function openSecret(
  ring: Keyring,
  sealedSecret: string,
  boardId: string,
): Promise<string> {
  const secret = await openContent(ring, sealedSecret, targetOf(boardId));
  secretBytes(secret);
  return secret;
}

/** The keyring wrapped under a publication's secret: given to a published board when its key moves on. */
export async function wrapForPublication(
  ring: Keyring,
  secret: string,
  boardId: string,
): Promise<string> {
  return wrapHanded(ring, secretBytes(secret), holderOf(boardId));
}

/** The keyring a visitor opens with the secret from the address: `wrong_key` for a secret that is not this publication's. */
export async function openPublication(
  keyring: string,
  secret: string,
  boardId: string,
): Promise<Keyring> {
  return unwrapHanded(keyring, secretBytes(secret), holderOf(boardId));
}
