/**
 * What the proxy needs of the settings. It runs on the Edge runtime, where `node:fs` is not there, so it cannot use `./env` (which reads secret
 * files), and it needs only three settings, none of them a secret. `process.env` is read here, in `src/config`, as everywhere (see
 * `process-env.test.ts`). Nothing in this file may import a Node built-in.
 */
export function edgeSettings(env: Record<string, string | undefined> = process.env): {
  /** The app is served over https (`TUSK_URL`). */
  secure: boolean;
  /** `next dev`. */
  development: boolean;
  /**
   * Standalone mode, Tusk's own accounts (`TUSK_AUTH_LOCAL`, `true` by default with no core): when it is off, their pages do not exist. Never on
   * beside a core, as `resolveAuth` decides (RFC 0001 §1); a value it refuses stops the server before the proxy matters.
   */
  authLocal: boolean;
  /** Suite mode (`TUSK_CORE_URL`): `/sign-in` and `/sign-up` exist only to send a person to core, and the other pages of Tusk's own accounts do not. */
  authSovereign: boolean;
} {
  const sovereign = (env.TUSK_CORE_URL ?? '').trim() !== '';
  const local = (env.TUSK_AUTH_LOCAL ?? '').trim();
  return {
    authLocal: !sovereign && local !== 'false',
    authSovereign: sovereign,
    secure: (env.TUSK_URL ?? '').startsWith('https://'),
    development: env.NODE_ENV === 'development',
  };
}
