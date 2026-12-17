/** Where the session's key secret is answered (`keySecrets`, auth.md §8.1): better-auth's routes are under `/api/auth`. */
export const KEY_SECRET_PATH = '/api/auth/sv/key-secret';

/**
 * Where a page goes once the keys are made, or opened for the first time since: the recovery kit, which sends the person on to `next` (a path on
 * Tusk, `/` otherwise) once it is kept, or at once when it already is.
 */
export function kitPath(next?: string | null): string {
  return `/keys/kit${next && next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`;
}
