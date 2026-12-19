import { safeReturnTo } from '@sovereignfs/auth';

/**
 * Suite mode's sign-in (RFC 0001 §1): Tusk's `/sign-in` and `/sign-up` render nothing of their own and send the browser to core at once, through
 * `@sovereignfs/auth`'s `/api/auth/sign-in/sovereign`, keeping where the person was going. Pure, so its outcomes are tested with no server.
 */

/**
 * What Tusk asks core to do with the person (OpenID Connect `prompt`): **`create`** opens core's sign-up in place of its sign-in, for _Create an
 * account_ (`@sovereignfs/auth` 0.7.0; a core before 0.140.0 shows its sign-in instead).
 */
export type CorePrompt = 'create';

/** The address that starts a sign-in at core, coming back to `returnTo`, asking for `prompt` when there is one. */
export const toCore = (returnTo: string, prompt?: CorePrompt): string =>
  `/api/auth/sign-in/sovereign?${prompt ? `prompt=${prompt}&` : ''}returnTo=${encodeURIComponent(returnTo)}`;

export type SuiteStep =
  | { readonly kind: 'go'; readonly to: string }
  | { readonly kind: 'show'; readonly error: string; readonly retry: string };

/**
 * What `/sign-in` or `/sign-up` does in suite mode (`/sign-up` asks core for `prompt=create`). Someone with a session goes where they were going;
 * a return from core with `?error=` is shown once, with a way to try again, and is never sent back to core by itself, so that a failure at core
 * cannot loop; anyone else is sent to core. `returnTo` is always a path on Tusk: anything else is `/`.
 */
export function suiteStep(
  signedIn: boolean,
  error: string | undefined,
  returnTo: string | string[] | undefined,
  prompt?: CorePrompt,
): SuiteStep {
  const back = safeReturnTo(returnTo);
  if (signedIn) return { kind: 'go', to: back };
  if (error) return { kind: 'show', error, retry: toCore(back, prompt) };
  return { kind: 'go', to: toCore(back, prompt) };
}
