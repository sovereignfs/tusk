import { afterEach, describe, expect, it, vi } from 'vitest';
import { kitPath } from './paths';

/** Where the app key comes from follows the instance's mode (RFC 0001 §3.1), never the account or the viewport. */
const settings = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock('../auth/server', () => ({ authSettings: () => settings.value }));
vi.mock('./server/vault', () => ({ getVault: async () => ({ vaultId: async () => 'vault-1' }) }));
const { keySourceFor } = await import('./server/source');

afterEach(() => (settings.value = undefined));

describe('where the app key comes from', () => {
  it('is Tusk’s vault standalone, with the address the password is derived with', async () => {
    settings.value = { url: 'https://tusk.example.com', local: true };
    expect(await keySourceFor('ada@example.com')).toEqual({
      kind: 'vault',
      vaultId: 'vault-1',
      email: 'ada@example.com',
    });
  });

  it('is core’s release in suite mode, coming back to the manifest’s key return address', async () => {
    settings.value = {
      url: 'https://tusk.example.com/',
      local: false,
      sovereign: { issuer: 'https://core.example.com', clientId: 'tusk-at-core' },
    };
    expect(await keySourceFor('ada@example.com')).toEqual({
      kind: 'core',
      core: 'https://core.example.com',
      clientId: 'tusk-at-core',
      returnTo: 'https://tusk.example.com/keys/return',
    });
  });

  it('is nowhere with no sign-in', async () => {
    expect(await keySourceFor('ada@example.com')).toBeUndefined();
  });
});

describe('the recovery kit’s address', () => {
  it('carries where to go after it, and nothing for the front page', () => {
    expect(kitPath()).toBe('/keys/kit');
    expect(kitPath('/')).toBe('/keys/kit');
    expect(kitPath('/desk?card=1')).toBe('/keys/kit?next=%2Fdesk%3Fcard%3D1');
  });
});
