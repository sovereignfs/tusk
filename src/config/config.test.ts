import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig, type LoadResult } from './index';
import { ConfigError } from '@sovereignfs/config';
import { readEnvironment, readSecret } from './env';

/** The problems of a bad environment, which every test below wants to read and none expects to be empty. */
function problems(result: LoadResult): readonly string[] {
  if (result.ok) throw new Error('the settings were accepted');
  return result.problems;
}

/**
 * The least an instance needs to start: a way in, which with no core is Tusk's own accounts (auth.md §5), and so an address and a secret. A test that
 * names one of these, or its file, gives its own.
 */
const SIGN_IN: Record<string, string> = {
  TUSK_URL: 'http://localhost:3000',
  TUSK_AUTH_SECRET: 'config-test-secret-0123456789abcdef-0123',
};

function load(
  env: Parameters<typeof loadConfig>[0],
  readFile?: Parameters<typeof loadConfig>[1],
): LoadResult {
  const given = Object.keys(env);
  const base = Object.fromEntries(
    Object.entries(SIGN_IN).filter(
      ([name]) => !given.some((g) => g === name || g === `${name}_FILE`),
    ),
  );
  return loadConfig({ ...base, ...env }, readFile);
}

describe('loadConfig', () => {
  it('accepts an address and a secret alone, and the database is then an sqld service at its default address', () => {
    const result = load({});
    expect(result).toMatchObject({
      ok: true,
      config: {
        url: 'http://localhost:3000',
        worker: true,
        database: { database: { form: 'sqld' } },
        auth: { local: true, sovereign: undefined },
      },
    });
  });

  it('does not start with no settings at all: Tusk’s own accounts are on by default, and need an address and a secret', () => {
    const all = problems(loadConfig({})).join(' ');
    expect(all).toContain('TUSK_URL');
    expect(all).toContain('TUSK_AUTH_SECRET');
  });

  it('reports a wrong database setting with the others, naming it', () => {
    const [problem] = problems(load({ TUSK_DB_DIALECT: 'mysql' }));
    expect(problem).toContain('TUSK_DB_DIALECT');
  });

  it('reads the PostgreSQL address from a file, and keeps it out of what it reports', () => {
    const result = load(
      { TUSK_DB_DIALECT: 'postgres', TUSK_POSTGRES_URL_FILE: '/run/db' },
      () => 'postgres://u:hunter2@db:5432/tusk\n',
    );
    expect(result).toMatchObject({ ok: true });
    const bad = problems(
      load(
        { TUSK_DB_DIALECT: 'postgres', TUSK_POSTGRES_URL_FILE: '/run/db' },
        () => 'hunter2 is not a url',
      ),
    );
    expect(bad.join(' ')).not.toContain('hunter2');
  });

  describe('TUSK_URL', () => {
    it('keeps the origin of an https address', () => {
      expect(load({ TUSK_URL: 'https://tusk.example.com/' })).toMatchObject({
        ok: true,
        config: { url: 'https://tusk.example.com' },
      });
    });

    it.each([
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://[::1]:3000',
      'http://x.localhost',
    ])('allows plain http on this machine: %s', (url) => {
      expect(load({ TUSK_URL: url }).ok).toBe(true);
    });

    it('refuses plain http anywhere else, naming the setting and not the value', () => {
      const [problem] = problems(load({ TUSK_URL: 'http://tusk.example.com' }));
      expect(problem).toContain('TUSK_URL');
      expect(problem).not.toContain('tusk.example.com');
    });

    it.each([
      ['not an address', 'not-an-address-value'],
      ['another scheme', 'ftp://tusk.example.com'],
      ['a path', 'https://tusk.example.com/app'],
      ['a query', 'https://tusk.example.com/?a=1'],
      ['a user name', 'https://me:secret@tusk.example.com'],
    ])('refuses %s, and never prints it', (_what, url) => {
      const result = problems(load({ TUSK_URL: url }));
      expect(result.join(' ')).toContain('TUSK_URL');
      expect(result.join(' ')).not.toContain('secret');
      expect(result.join(' ')).not.toContain(url);
    });
  });

  describe('TUSK_WORKER', () => {
    it('is on unless it says off', () => {
      expect(load({ TUSK_WORKER: 'off' })).toMatchObject({ config: { worker: false } });
      expect(load({ TUSK_WORKER: 'on' })).toMatchObject({ config: { worker: true } });
    });

    it('refuses anything else', () => {
      expect(problems(load({ TUSK_WORKER: 'yes' }))[0]).toContain('TUSK_WORKER');
    });
  });

  describe('TUSK_DB_ENCRYPTION', () => {
    const KEY = 'a'.repeat(64);
    it('is off unless it says on, and on needs the instance key', () => {
      expect(load({})).toMatchObject({ config: { operatorEncryption: false } });
      expect(load({ TUSK_DB_ENCRYPTION: 'off' })).toMatchObject({
        config: { operatorEncryption: false },
      });
      expect(load({ TUSK_DB_ENCRYPTION: 'on', TUSK_ENCRYPTION_KEY: KEY })).toMatchObject({
        config: { operatorEncryption: true },
      });
      const without = problems(load({ TUSK_DB_ENCRYPTION: 'on' }));
      expect(without.join(' ')).toContain('TUSK_DB_ENCRYPTION=on needs TUSK_ENCRYPTION_KEY');
      expect(without.join(' ')).not.toContain(KEY);
      expect(problems(load({ TUSK_DB_ENCRYPTION: 'yes' }))[0]).toContain('TUSK_DB_ENCRYPTION');
    });
  });

  describe('Web Push', () => {
    // The shapes of a VAPID pair (`npx web-push generate-vapid-keys`): a 65-byte public key and a 32-byte private key, in URL-safe base64.
    const PUBLIC = 'B'.repeat(87);
    const PRIVATE = 'p'.repeat(43);
    const given = {
      TUSK_ENCRYPTION_KEY: 'a'.repeat(64),
      TUSK_VAPID_PUBLIC_KEY: PUBLIC,
      TUSK_VAPID_PRIVATE_KEY: PRIVATE,
      TUSK_VAPID_SUBJECT: 'mailto:admin@example.com',
    };
    it('is off with none, and on with all three', () => {
      expect(load({})).toMatchObject({ config: { push: undefined } });
      expect(load(given)).toMatchObject({
        config: {
          push: { publicKey: PUBLIC, privateKey: PRIVATE, subject: 'mailto:admin@example.com' },
        },
      });
      expect(load({ ...given, TUSK_VAPID_SUBJECT: 'https://tusk.example.com' }).ok).toBe(true);
    });
    it('stops, naming the setting and never its value, for a key or an address that is not what a push service takes', () => {
      for (const [name, value] of [
        ['TUSK_VAPID_PUBLIC_KEY', 'short'],
        ['TUSK_VAPID_PRIVATE_KEY', 'not base64 !!'],
        ['TUSK_VAPID_SUBJECT', 'admin@example.com'],
        ['TUSK_VAPID_SUBJECT', 'http://tusk.example.com'],
      ] as const) {
        const result = load({ ...given, [name]: value });
        const said = problems(result).join(' ');
        expect(said, name).toContain(name);
        expect(said).not.toContain(value);
      }
    });
  });

  describe('TUSK_GITHUB_API_URL', () => {
    it('is GitHub itself unless it names another, and keeps the path of an Enterprise Server', () => {
      expect(load({})).toMatchObject({ config: { githubApiUrl: 'https://api.github.com' } });
      expect(load({ TUSK_GITHUB_API_URL: 'https://ghe.example.com/api/v3/' })).toMatchObject({
        config: { githubApiUrl: 'https://ghe.example.com/api/v3' },
      });
      expect(load({ TUSK_GITHUB_API_URL: 'http://localhost:4010' })).toMatchObject({
        config: { githubApiUrl: 'http://localhost:4010' },
      });
    });

    it.each([
      'http://api.github.com',
      'https://user:pass@ghe.example.com',
      'https://ghe.example.com?x=1',
      'not an address',
    ])('stops the server on %s, naming the setting and not the address', (value) => {
      const result = problems(load({ TUSK_GITHUB_API_URL: value })).join(' ');
      expect(result).toContain('TUSK_GITHUB_API_URL');
      expect(result).not.toContain(value);
    });
  });

  /** Sovereign sign-in is a way in, so it needs what any way in needs: the address people use, and a secret to sign sessions with. */
  const SIGNED_IN = {
    TUSK_URL: 'https://tusk.example.com',
    TUSK_AUTH_SECRET: 'a-secret-that-is-at-least-thirty-two-characters-long',
  };

  describe('settings that go together', () => {
    it.each([
      ['TUSK_CORE_URL', 'Sovereign sign-in'],
      ['TUSK_CORE_CLIENT_ID', 'Sovereign sign-in'],
      ['TUSK_VAPID_PUBLIC_KEY', 'Web Push'],
      ['TUSK_GITHUB_APP_ID', 'the GitHub App'],
    ])('stops on %s given alone', (name, what) => {
      const [problem] = problems(load({ [name]: 'value-that-must-not-appear' }));
      expect(problem).toContain(what);
      expect(problem).not.toContain('value-that-must-not-appear');
    });

    it('names what is missing', () => {
      const [problem] = problems(
        load({ TUSK_CORE_URL: 'https://core.example.com', TUSK_CORE_CLIENT_ID: 'a' }),
      );
      expect(problem).toContain('TUSK_CORE_CLIENT_SECRET is missing');
    });

    it('accepts all of a group', () => {
      expect(
        load({
          ...SIGNED_IN,
          TUSK_ENCRYPTION_KEY: 'a'.repeat(64),
          TUSK_CORE_URL: 'https://core.example.com',
          TUSK_CORE_CLIENT_ID: 'a',
          TUSK_CORE_CLIENT_SECRET: 'b',
        }).ok,
      ).toBe(true);
    });

    it('counts a secret given as a file as given', () => {
      const files: Record<string, string> = { '/run/secret': 's3cret\n' };
      const result = load(
        {
          ...SIGNED_IN,
          TUSK_ENCRYPTION_KEY: 'a'.repeat(64),
          TUSK_CORE_URL: 'https://core.example.com',
          TUSK_CORE_CLIENT_ID: 'a',
          TUSK_CORE_CLIENT_SECRET_FILE: '/run/secret',
        },
        (path) => files[path] ?? '',
      );
      expect(result.ok).toBe(true);
    });

    it('stops on an SMTP host with no sender', () => {
      expect(problems(load({ TUSK_SMTP_HOST: 'smtp.example.com' }))[0]).toContain('TUSK_SMTP_FROM');
      expect(load({ TUSK_SMTP_HOST: 'smtp.example.com', TUSK_SMTP_FROM: 'Tasks <a@b.c>' }).ok).toBe(
        true,
      );
    });
  });

  describe('the instance key', () => {
    const key = Buffer.alloc(32, 7);
    const other = Buffer.alloc(32, 9);
    const ringOf = (result: LoadResult) => (result.ok ? result.config.encryption : undefined);

    it('is optional: with none there is no ring, and nothing is wrong', () => {
      const result = load({});
      expect(result.ok && result.config.encryption).toBeUndefined();
    });

    it('is read in base64, URL-safe base64 and hex, from the setting or its file, and known by a fingerprint', () => {
      for (const text of [key.toString('base64'), key.toString('base64url'), key.toString('hex')]) {
        const ring = ringOf(load({ TUSK_ENCRYPTION_KEY: text }));
        expect(ring?.current.key.equals(key), text).toBe(true);
        expect(ring?.current.fingerprint).toMatch(/^[0-9a-f]{16}$/);
        expect(ring?.previous).toBeUndefined();
      }
      const fromFile = ringOf(
        load({ TUSK_ENCRYPTION_KEY_FILE: '/run/key' }, () => `${key.toString('base64')}\n`),
      );
      expect(fromFile?.current.key.equals(key)).toBe(true);
    });

    it('may have the key it replaces beside it, for the restart that moves the credentials', () => {
      const ring = ringOf(
        load({
          TUSK_ENCRYPTION_KEY: key.toString('hex'),
          TUSK_ENCRYPTION_KEY_PREVIOUS: other.toString('hex'),
        }),
      );
      expect(ring?.current.key.equals(key)).toBe(true);
      expect(ring?.previous?.key.equals(other)).toBe(true);
      expect(ring?.previous?.fingerprint).not.toBe(ring?.current.fingerprint);
    });

    it('stops the server for a key that is not one, a previous key with no current one, and the same key twice, naming the setting and never its value', () => {
      const secret = 'hunter2-NOT-A-KEY';
      const wrong = problems(load({ TUSK_ENCRYPTION_KEY: secret }));
      expect(wrong.join(' ')).toContain('TUSK_ENCRYPTION_KEY is not a key');
      expect(
        problems(load({ TUSK_ENCRYPTION_KEY: Buffer.alloc(16).toString('hex') })).join(' '),
      ).toContain('not a key');
      expect(
        problems(
          load({
            TUSK_ENCRYPTION_KEY: key.toString('hex'),
            TUSK_ENCRYPTION_KEY_PREVIOUS: secret,
          }),
        ).join(' '),
      ).toContain('TUSK_ENCRYPTION_KEY_PREVIOUS is not a key');
      expect(
        problems(load({ TUSK_ENCRYPTION_KEY_PREVIOUS: key.toString('hex') })).join(' '),
      ).toContain('no TUSK_ENCRYPTION_KEY to move');
      expect(
        problems(
          load({
            TUSK_ENCRYPTION_KEY: key.toString('hex'),
            TUSK_ENCRYPTION_KEY_PREVIOUS: key.toString('base64'),
          }),
        ).join(' '),
      ).toContain('the same key');
      for (const message of [
        ...wrong,
        ...problems(
          load({
            TUSK_ENCRYPTION_KEY: key.toString('hex'),
            TUSK_ENCRYPTION_KEY_PREVIOUS: secret,
          }),
        ),
      ])
        expect(message).not.toContain(secret);
    });
  });

  it('reports every problem at once, so that one run fixes them all', () => {
    const result = problems(
      load({ TUSK_URL: 'tusk', TUSK_WORKER: 'x', TUSK_VAPID_PUBLIC_KEY: 'k' }),
    );
    expect(result).toHaveLength(3);
  });

  it('turns an unreadable secret file into a problem that names the variable and not the path', () => {
    const result = problems(
      load({ TUSK_AUTH_SECRET_FILE: '/run/secrets/nowhere' }, () => {
        throw new Error('ENOENT /run/secrets/nowhere');
      }),
    );
    expect(result.join(' ')).toContain('TUSK_AUTH_SECRET_FILE');
    expect(result.join(' ')).not.toContain('/run/secrets/nowhere');
  });
});

describe('reading the environment', () => {
  const read = (env: Record<string, string | undefined>, name: string, readFile?: () => string) => {
    const reading = readEnvironment(env, readFile);
    if (!reading.ok) throw new Error(reading.problems.join(' '));
    return reading.read(name);
  };

  it('reads the plain name', () => {
    expect(read({ TUSK_URL: 'a' }, 'TUSK_URL')).toBe('a');
  });

  it('treats an empty value as no value', () => {
    expect(read({ TUSK_URL: '' }, 'TUSK_URL')).toBeUndefined();
    expect(read({}, 'TUSK_URL')).toBeUndefined();
  });

  it('reads a secret from its file, and drops one trailing line break and no more', () => {
    expect(read({ TUSK_AUTH_SECRET_FILE: '/f' }, 'TUSK_AUTH_SECRET', () => ' spaced \n\n')).toBe(
      ' spaced \n',
    );
  });

  it('refuses a secret given both ways (contracts/env.md §3: the file no longer wins)', () => {
    const reading = readEnvironment(
      { TUSK_AUTH_SECRET: 'plain', TUSK_AUTH_SECRET_FILE: '/f' },
      () => 'x',
    );
    expect(reading).toEqual({
      ok: false,
      problems: ['TUSK_AUTH_SECRET is set together with TUSK_AUTH_SECRET_FILE; set only one.'],
    });
    expect(problems(load({ TUSK_AUTH_SECRET: 'plain', TUSK_AUTH_SECRET_FILE: '/f' }))).toHaveLength(
      1,
    );
  });

  it('refuses a file for a setting that is not a secret, rather than ignoring it', () => {
    expect(readEnvironment({ TUSK_CORE_URL_FILE: '/run/core' }, () => 'https://core.test')).toEqual(
      {
        ok: false,
        problems: ['TUSK_CORE_URL_FILE is not read: only a secret can be given as a file.'],
      },
    );
  });

  it('names the variable, never the path or the cause, of a file that cannot be read', () => {
    const reading = readEnvironment({ TUSK_AUTH_SECRET_FILE: '/secret/path' }, () => {
      throw new Error('boom /secret/path');
    });
    expect(reading).toEqual({
      ok: false,
      problems: ['TUSK_AUTH_SECRET_FILE names a file that cannot be read.'],
    });
  });

  it('reads one secret alone, and throws a ConfigError for a file it cannot read', () => {
    expect(readSecret({ TUSK_POSTGRES_URL: 'p' }, 'TUSK_POSTGRES_URL')).toBe('p');
    expect(() =>
      readSecret({ TUSK_POSTGRES_URL_FILE: '/x' }, 'TUSK_POSTGRES_URL', () => {
        throw new Error('no');
      }),
    ).toThrow(ConfigError);
  });

  describe('the GitHub App', () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    const APP = {
      TUSK_URL: 'https://tusk.example.com',
      TUSK_GITHUB_APP_ID: '12345',
      TUSK_GITHUB_APP_SLUG: 'tusk-example',
      TUSK_GITHUB_APP_CLIENT_ID: 'Iv1.abc',
      TUSK_GITHUB_APP_CLIENT_SECRET: 'client-secret-xyz',
      TUSK_GITHUB_APP_WEBHOOK_SECRET: 'hook-secret-xyz',
      TUSK_GITHUB_APP_PRIVATE_KEY: pem,
    };
    const appOf = (env: Record<string, string | undefined>) => {
      const result = load(env);
      if (!result.ok) throw new Error(result.problems.join(' '));
      return result.config.githubApp;
    };

    it('is off when none of it is set, and on with all of it, the key as PEM or as one line with \\n', () => {
      expect(appOf({})).toBeUndefined();
      expect(appOf(APP)).toMatchObject({ appId: '12345', slug: 'tusk-example' });
      const oneLine = { ...APP, TUSK_GITHUB_APP_PRIVATE_KEY: pem.trim().replace(/\n/g, '\\n') };
      expect(appOf(oneLine)?.privateKey).toContain('\n');
    });

    it('reads the secrets from files', () => {
      const result = load(
        { ...APP, TUSK_GITHUB_APP_PRIVATE_KEY: undefined, TUSK_GITHUB_APP_PRIVATE_KEY_FILE: '/k' },
        () => pem,
      );
      expect(result.ok).toBe(true);
    });

    it('stops the server on a key that is not a key, an id that is not a number, and no address, naming the setting and no value', () => {
      const bad = problems(
        load({ ...APP, TUSK_GITHUB_APP_PRIVATE_KEY: 'not-a-key-secret-value' }),
      ).join(' ');
      expect(bad).toContain('TUSK_GITHUB_APP_PRIVATE_KEY');
      expect(bad).not.toContain('not-a-key-secret-value');
      expect(problems(load({ ...APP, TUSK_GITHUB_APP_ID: 'abc' })).join(' ')).toContain(
        'TUSK_GITHUB_APP_ID',
      );
      expect(problems(load({ ...APP, TUSK_URL: undefined })).join(' ')).toContain('TUSK_URL');
      expect(
        problems(load({ ...APP, TUSK_GITHUB_APP_WEBHOOK_SECRET: undefined })).join(' '),
      ).toContain('TUSK_GITHUB_APP_WEBHOOK_SECRET');
    });
  });
});
