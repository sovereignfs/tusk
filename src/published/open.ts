import { openPublication } from '../cipher/publication';
import { hasSealed, openTree } from '../cipher/open-tree';
import type { PublishedBoard } from '../workspaces/published';

/**
 * **A published board opened in the visitor's browser** (RFC 0001 §5, task 20.5): a sealed board comes with its keyring wrapped under the link's secret,
 * and the secret is what the address has after `#`. Every sealed value is opened where it is found (`openTree`), with this board's keyring and no other;
 * a value that does not open, or an address with no secret or the wrong one, shows `WAITING` and never ciphertext. A board that is not sealed is as it is.
 */
export async function openPublished(
  board: PublishedBoard,
  /** The address's fragment, with or without its `#`. */
  fragment: string,
): Promise<{ board: PublishedBoard; opened: boolean }> {
  if (board.keyring === null || !hasSealed(board)) return { board, opened: true };
  const secret = fragment.startsWith('#') ? fragment.slice(1) : fragment;
  let ring: Awaited<ReturnType<typeof openPublication>> | undefined;
  try {
    ring = secret === '' ? undefined : await openPublication(board.keyring, secret, board.id);
  } catch {
    ring = undefined;
  }
  const result = await openTree(board, (scope, scopeId) =>
    scope === 'board' && scopeId === board.id ? ring : undefined,
  );
  return { board: result.value, opened: ring !== undefined && result.waiting === 0 };
}
