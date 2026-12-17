import type { Problem } from '../config';

/**
 * How people sign in (DESIGN.md §6), checked once at start-up with the other settings (`src/config/index.ts`), which is why this reads through
 * a function it is given and not the environment. A wrong setting is a problem that stops the server, and no message carries a value.
 *
 *   TUSK_AUTH_LOCAL                 `true` or `false` (contracts/env.md): Tusk's own accounts, with a password, passkeys and an authenticator app.
 *                                    `true` by default with no core, `false` with one. `1` and `0` are refused. Off means off: the pages and routes
 *                                    of Tusk's own accounts answer 404.
 *   TUSK_AUTH_SECRET[_FILE]         32 characters or more, to sign sessions and tokens. Required in either mode.
 *   TUSK_AUTH_SIGNUP                for Tusk's own accounts. `closed` (the default in standalone mode): the first account is made and then
 *                                    sign-up is refused, by the server. `open`: anyone who can reach the page. A self-hoster who forgets is not an
 *                                    open registration. In suite mode the core decides who may sign in, and the default is `open`.
 *   TUSK_AUTH_PASSWORD_MIN_LENGTH   the shortest password, 10 by default.
 *   TUSK_URL                        the address people use; required with either way (links, cookies, passkeys and the redirect are made from it).
 *   TUSK_CORE_URL, TUSK_CORE_CLIENT_ID, TUSK_CORE_CLIENT_SECRET[_FILE]
 *                                   Sovereign sign-in, through a core (DESIGN.md §6): all three or none.
 *
 * **One way in, never both** (RFC 0001 §1): with a core it is **suite mode**, through core only; without, **standalone mode**, Tusk's own accounts.
 * An instance that sets both starts in suite mode, with Tusk's own accounts off, and says so once at start-up (`localIgnored`), naming the settings
 * to remove. An instance with neither way in does not start (auth.md §5).
 */
export interface AuthSettings {
  /** The address people use, an origin with no path. */
  readonly url: string;
  readonly secret: string;
  readonly signUp: 'open' | 'closed';
  readonly passwordMinLength: number;
  /** Tusk's own accounts are on (standalone mode): a password, passkeys and an authenticator app. Never on with `sovereign`. */
  readonly local: boolean;
  /** `TUSK_AUTH_LOCAL` was on beside a core, and is off: suite mode wins. The settings that do nothing now, to say once at start-up. */
  readonly localIgnored?: readonly string[];
  /** Sign-in through a core (suite mode), or `undefined` when it is not set up (standalone mode). */
  readonly sovereign: SovereignSettings | undefined;
}

/** Which of the two modes an instance is in (RFC 0001 §1): through a core, or with Tusk's own accounts. */
export const modeOf = (settings: AuthSettings): 'suite' | 'standalone' =>
  settings.sovereign ? 'suite' : 'standalone';

export interface SovereignSettings {
  /** Core's address, its OIDC issuer: an origin, with no path. Its discovery document is at `/.well-known/openid-configuration` under it. */
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
}

/** The id Sovereign sign-in is known by: it is in the redirect address registered with core, and it is the `provider_id` of the account it makes. */
export const SOVEREIGN_PROVIDER_ID = 'sovereign';

/** What Tusk asks core for. The manifest (`sovereign.manifest.json`) says the same, which a test holds it to. */
// `keys` (core-app §3.6.2): the person's keys and others' public keys, to hand a workspace's keys on (RFC 0001 §3.4); core gives it to an app with a key
// return address. `offline_access`: a refresh token, sealed in the auth store (`sdkTokenStore`), so the server can ask core for those keys for the person.
export const SOVEREIGN_SCOPES = ['openid', 'profile', 'email', 'keys', 'offline_access'];

export const MIN_SECRET_LENGTH = 32;
const DEFAULT_PASSWORD_MIN_LENGTH = 10;
const LONGEST_MIN_PASSWORD = 128;

/** The code a refused sign-up carries, in the API's answer. */
export const SIGNUP_CLOSED = 'SIGNUP_CLOSED';

/** Reads a setting by name, as `loadConfig` does: a secret may be a file, and an empty value is no value. */
export type Read = (name: string) => string | undefined;

/**
 * `url` is `TUSK_URL` once checked, and absent when it was not given or was wrong (which `loadConfig` has already reported). Returns the
 * settings, or `undefined` when sign-in is off; a wrong setting is pushed to `problems`.
 */
export function resolveAuth(
  read: Read,
  url: string | undefined,
  problems: Problem[],
): AuthSettings | undefined {
  // The contract's default (auth.md §5): Tusk's own accounts unless a core is named. A core named only in part is a problem of its own.
  const coreNamed = read('TUSK_CORE_URL') !== undefined;
  const asked = readBoolean(read, 'TUSK_AUTH_LOCAL', !coreNamed, problems);
  const sovereign = resolveSovereign(read, problems);
  if (!asked && !sovereign) {
    if (!coreNamed && read('TUSK_AUTH_LOCAL') === 'false') {
      problems.push(
        'TUSK_AUTH_LOCAL is false and no core is set (TUSK_CORE_URL), so nobody could sign in. Remove TUSK_AUTH_LOCAL, or set up a core.',
      );
    }
    return undefined;
  }
  // Suite mode wins: a core is the way in, never beside Tusk's own accounts.
  const local = asked && !sovereign;
  const localIgnored =
    asked && sovereign
      ? ['TUSK_AUTH_LOCAL', 'TUSK_AUTH_SIGNUP', 'TUSK_AUTH_PASSWORD_MIN_LENGTH'].filter(
          (name) => read(name) !== undefined,
        )
      : undefined;
  const why = local ? 'Tusk signs people in with its own accounts' : 'Sovereign sign-in is set';

  if (url === undefined && read('TUSK_URL') === undefined) {
    problems.push(
      `${why}, so TUSK_URL (the address people use) is required: links, cookies and the sign-in redirect are made from it.`,
    );
  }

  const secret = read('TUSK_AUTH_SECRET');
  if (secret === undefined) {
    problems.push(`${why}, so TUSK_AUTH_SECRET (or TUSK_AUTH_SECRET_FILE) is required.`);
  } else if (secret.length < MIN_SECRET_LENGTH) {
    problems.push(
      `TUSK_AUTH_SECRET must be at least ${MIN_SECRET_LENGTH} characters (openssl rand -base64 48 makes one).`,
    );
  }

  // Unset, it is closed in standalone mode. In suite mode the core already decides who may sign in, and the setting is for Tusk's own
  // sign-ups, which suite mode has none of (contracts/app-manifest.md §4 in sovereignfs/sovereign).
  const rawSignUp = (read('TUSK_AUTH_SIGNUP') ?? '').toLowerCase() || (local ? 'closed' : 'open');
  if (rawSignUp !== 'open' && rawSignUp !== 'closed') {
    problems.push('TUSK_AUTH_SIGNUP is open or closed.');
  }

  const rawLength = read('TUSK_AUTH_PASSWORD_MIN_LENGTH');
  let passwordMinLength = DEFAULT_PASSWORD_MIN_LENGTH;
  if (rawLength !== undefined) {
    const parsed = Number(rawLength);
    if (!Number.isInteger(parsed) || parsed < 8 || parsed > LONGEST_MIN_PASSWORD) {
      problems.push(
        `TUSK_AUTH_PASSWORD_MIN_LENGTH is a whole number from 8 to ${LONGEST_MIN_PASSWORD}.`,
      );
    } else passwordMinLength = parsed;
  }

  if (url === undefined || secret === undefined) return undefined;
  if (secret.length < MIN_SECRET_LENGTH || (rawSignUp !== 'open' && rawSignUp !== 'closed')) {
    return undefined;
  }
  return {
    url,
    secret,
    signUp: rawSignUp,
    passwordMinLength,
    local,
    ...(localIgnored && localIgnored.length > 0 ? { localIgnored } : {}),
    sovereign,
  };
}

/**
 * Sovereign sign-in: off when none of the three is given, and a problem (from `loadConfig`'s groups) when only some are, in which case it is
 * left off here and the problem is what stops the server. The secret may be a file.
 */
function resolveSovereign(read: Read, problems: Problem[]): SovereignSettings | undefined {
  const issuer = read('TUSK_CORE_URL');
  const clientId = read('TUSK_CORE_CLIENT_ID');
  const clientSecret = read('TUSK_CORE_CLIENT_SECRET');
  if (issuer === undefined || clientId === undefined || clientSecret === undefined) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(issuer);
  } catch {
    problems.push('TUSK_CORE_URL is not an address. Give it as https://sovereign.example.com.');
    return undefined;
  }
  // The client secret goes to this host, and the people who sign in are trusted as it says they are.
  if (
    parsed.protocol !== 'https:' &&
    !(parsed.protocol === 'http:' && isLocalHost(parsed.hostname))
  ) {
    problems.push('TUSK_CORE_URL must be https, except on localhost.');
    return undefined;
  }
  if (parsed.search || parsed.hash || parsed.username || parsed.password) {
    problems.push('TUSK_CORE_URL has no user, query or fragment.');
    return undefined;
  }
  // Core's issuer is the instance's own address (core-app §3.6), and the SDK takes no other.
  if (parsed.pathname !== '/') {
    problems.push(
      'TUSK_CORE_URL is the instance’s own address, with no path: https://sovereign.example.com.',
    );
    return undefined;
  }
  return {
    issuer: parsed.origin,
    clientId,
    clientSecret,
  };
}

function isLocalHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname.endsWith('.localhost')
  );
}

/**
 * A boolean of the contract (contracts/env.md): exactly `true` or `false`, and `fallback` when it is not given. Anything else, `1` and `0` among
 * it, is a mistake and is not guessed at.
 */
function readBoolean(read: Read, name: string, fallback: boolean, problems: Problem[]): boolean {
  const value = read(name);
  if (value === undefined) return fallback;
  if (value === 'true') return true;
  if (value === 'false') return false;
  problems.push(`${name} is true or false.`);
  return fallback;
}
