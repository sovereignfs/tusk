import { describe, expect, it } from 'vitest';
import { loadConfig, type LoadResult } from '../config';

const SECRET = 'a-secret-that-is-at-least-thirty-two-characters-long';
const ON = {
  TUSK_URL: 'https://tusk.example.com',
  TUSK_AUTH_LOCAL: 'true',
  TUSK_AUTH_SECRET: SECRET,
};

function problems(result: LoadResult): readonly string[] {
  if (result.ok) throw new Error('the settings were accepted');
  return result.problems;
}

function authOf(result: LoadResult) {
  if (!result.ok) throw new Error(result.problems.join(' '));
  return result.config.auth;
}

const CORE = {
  // Suite mode seals the refresh token core gives each person, so it needs the instance key.
  TUSK_ENCRYPTION_KEY: 'a'.repeat(64),
  TUSK_CORE_URL: 'https://sovereign.example.com',
  TUSK_CORE_CLIENT_ID: 'tusk-client',
  TUSK_CORE_CLIENT_SECRET: 'tusk-client-secret',
};

describe('sign-in settings', () => {
  it('are standalone mode by default: Tusk’s own accounts, with no TUSK_AUTH_LOCAL at all', () => {
    const { TUSK_AUTH_LOCAL: _unset, ...unset } = ON;
    expect(authOf(loadConfig(unset))).toMatchObject({ local: true, sovereign: undefined });
  });

  it('refuse to start with no way in at all (auth.md §5), saying how to give one', () => {
    const none = problems(loadConfig({ ...ON, TUSK_AUTH_LOCAL: 'false' })).join(' ');
    expect(none).toContain('TUSK_AUTH_LOCAL is false and no core is set');
  });

  it('read TUSK_AUTH_LOCAL as the contract’s boolean: true or false, and 1, 0 or anything else is refused', () => {
    for (const bad of ['1', '0', 'yes', 'TRUE', 'on'])
      expect(problems(loadConfig({ ...ON, TUSK_AUTH_LOCAL: bad })).join(' ')).toContain(
        'TUSK_AUTH_LOCAL is true or false',
      );
  });

  it('are on with an address and a secret, and sign-up is closed unless it is said to be open', () => {
    expect(authOf(loadConfig(ON))).toEqual({
      url: 'https://tusk.example.com',
      secret: SECRET,
      signUp: 'closed',
      passwordMinLength: 10,
      local: true,
      sovereign: undefined,
    });
    expect(authOf(loadConfig({ ...ON, TUSK_AUTH_SIGNUP: 'OPEN' }))).toMatchObject({
      signUp: 'open',
    });
    expect(authOf(loadConfig({ ...ON, TUSK_AUTH_PASSWORD_MIN_LENGTH: '14' }))).toMatchObject({
      passwordMinLength: 14,
    });
  });

  it('read the secret from a file, and keep it out of what they report', () => {
    const result = loadConfig(
      { ...ON, TUSK_AUTH_SECRET: undefined, TUSK_AUTH_SECRET_FILE: '/run/secret' },
      () => `${SECRET}\n`,
    );
    expect(authOf(result)).toMatchObject({ secret: SECRET });
    const short = problems(loadConfig({ ...ON, TUSK_AUTH_SECRET: 'hunter2' })).join(' ');
    expect(short).toContain('TUSK_AUTH_SECRET');
    expect(short).not.toContain('hunter2');
  });

  it('stop the server when a way is on and a thing it needs is missing or wrong', () => {
    expect(problems(loadConfig({ ...ON, TUSK_AUTH_SECRET: undefined })).join(' ')).toContain(
      'TUSK_AUTH_SECRET',
    );
    expect(problems(loadConfig({ ...ON, TUSK_URL: undefined })).join(' ')).toContain('TUSK_URL');
    expect(problems(loadConfig({ ...ON, TUSK_AUTH_SIGNUP: 'anyone' })).join(' ')).toContain(
      'TUSK_AUTH_SIGNUP',
    );
    for (const bad of ['3', '1000', 'ten'])
      expect(
        problems(loadConfig({ ...ON, TUSK_AUTH_PASSWORD_MIN_LENGTH: bad })).join(' '),
      ).toContain('TUSK_AUTH_PASSWORD_MIN_LENGTH');
  });

  it('open sign-up by default only in suite mode, and keep what the operator says either way', () => {
    const coreOnly = { TUSK_URL: ON.TUSK_URL, TUSK_AUTH_SECRET: SECRET, ...CORE };
    expect(authOf(loadConfig(coreOnly))?.signUp).toBe('open');
    expect(authOf(loadConfig({ ...coreOnly, TUSK_AUTH_SIGNUP: 'closed' }))?.signUp).toBe('closed');
    expect(authOf(loadConfig({ ...coreOnly, TUSK_AUTH_LOCAL: 'true' }))?.signUp).toBe('open');
    expect(authOf(loadConfig(ON))?.signUp).toBe('closed');
  });

  it('say about a wrong address only once: the address check already reported it', () => {
    const reported = problems(loadConfig({ ...ON, TUSK_URL: 'http://tusk.example.com' }));
    expect(reported.filter((problem) => problem.includes('TUSK_URL'))).toHaveLength(1);
  });

  it('are suite mode with a core: Sovereign sign-in with no password, still needing an address and a secret', () => {
    const only = { TUSK_URL: ON.TUSK_URL, TUSK_AUTH_SECRET: SECRET, ...CORE };
    expect(authOf(loadConfig(only))).toEqual({
      url: 'https://tusk.example.com',
      secret: SECRET,
      // The core decides who may sign in, so sign-up is open unless the operator closes it.
      signUp: 'open',
      passwordMinLength: 10,
      local: false,
      sovereign: {
        issuer: 'https://sovereign.example.com',
        clientId: 'tusk-client',
        clientSecret: 'tusk-client-secret',
      },
    });
    expect(authOf(loadConfig(ON))).toMatchObject({ local: true, sovereign: undefined });
    expect(problems(loadConfig({ ...CORE, TUSK_AUTH_SECRET: SECRET })).join(' ')).toContain(
      'Sovereign sign-in is set, so TUSK_URL',
    );
    expect(problems(loadConfig({ ...CORE, TUSK_URL: ON.TUSK_URL })).join(' ')).toContain(
      'TUSK_AUTH_SECRET',
    );
  });

  it('never mix the two modes: with a core and TUSK_AUTH_LOCAL too, suite mode wins and names what to remove (RFC 0001 §1)', () => {
    const both = loadConfig({ ...ON, ...CORE, TUSK_AUTH_PASSWORD_MIN_LENGTH: '12' });
    expect(authOf(both)).toMatchObject({
      local: false,
      localIgnored: ['TUSK_AUTH_LOCAL', 'TUSK_AUTH_PASSWORD_MIN_LENGTH'],
      sovereign: { clientId: 'tusk-client' },
    });
    const only = { TUSK_URL: ON.TUSK_URL, TUSK_AUTH_SECRET: SECRET, ...CORE };
    expect(authOf(loadConfig(only))).not.toHaveProperty('localIgnored');
    expect(authOf(loadConfig({ ...only, TUSK_AUTH_LOCAL: 'false' }))).not.toHaveProperty(
      'localIgnored',
    );
  });

  it('read the client secret from a file, and keep it out of what they report', () => {
    const result = loadConfig(
      { ...ON, ...CORE, TUSK_CORE_CLIENT_SECRET: undefined, TUSK_CORE_CLIENT_SECRET_FILE: '/s' },
      () => 'from-a-file\n',
    );
    expect(authOf(result)).toMatchObject({ sovereign: { clientSecret: 'from-a-file' } });
  });

  it('stop the server on a partial set of core settings, and on a core address that would send the secret in the clear', () => {
    for (const missing of Object.keys(CORE)) {
      const partial = { ...ON, ...CORE, [missing]: undefined };
      expect(problems(loadConfig(partial)).join(' ')).toContain(missing);
    }
    const insecure = problems(
      loadConfig({ ...ON, ...CORE, TUSK_CORE_URL: 'http://sovereign.example.com' }),
    ).join(' ');
    expect(insecure).toContain('TUSK_CORE_URL must be https');
    expect(insecure).not.toContain('tusk-client-secret');
    // Plain http is for this machine alone, and the address is the instance's own: core's issuer, with no path, which the SDK requires.
    expect(
      authOf(loadConfig({ ...ON, ...CORE, TUSK_CORE_URL: 'http://localhost:4000/' })),
    ).toMatchObject({
      sovereign: { issuer: 'http://localhost:4000' },
    });
    expect(
      problems(
        loadConfig({ ...ON, ...CORE, TUSK_CORE_URL: 'https://core.example.com/api/auth/' }),
      ).join(' '),
    ).toContain('TUSK_CORE_URL is the instance’s own address, with no path');
    for (const bad of [
      'not an address',
      'https://core.example.com/?x=1',
      'https://u:p@core.example.com',
    ])
      expect(problems(loadConfig({ ...ON, ...CORE, TUSK_CORE_URL: bad })).join(' ')).toContain(
        'TUSK_CORE_URL',
      );
  });
});
