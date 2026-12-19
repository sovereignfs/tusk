import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, proxy } from './proxy';

const request = (path: string, base = 'https://tusk.example.com') =>
  new NextRequest(`${base}${path}`);

/** The `x-middleware-request-*` headers Next copies onto a response: what the page will see as its request's. */
const forwarded = (response: Response, name: string) =>
  response.headers.get(`x-middleware-request-${name}`);

afterEach(() => vi.unstubAllEnvs());

describe('the proxy', () => {
  it('sends a page with a Content-Security-Policy that carries the nonce the page is given', () => {
    vi.stubEnv('TUSK_URL', 'https://tusk.example.com');
    const response = proxy(request('/'));
    const policy = response.headers.get('content-security-policy') ?? '';
    const nonce = forwarded(response, 'x-nonce') ?? '';
    expect(nonce).not.toBe('');
    expect(policy).toContain(`'nonce-${nonce}'`);
    // The page's own copy of the request is given the same policy, which is where Next reads the nonce from.
    expect(forwarded(response, 'content-security-policy')).toBe(policy);
  });

  it('makes a new nonce for every request', () => {
    const nonces = new Set(
      Array.from({ length: 50 }, () => forwarded(proxy(request('/desk/1')), 'x-nonce')),
    );
    expect(nonces.size).toBe(50);
  });

  it('puts the policy on every kind of page: the landing page, a list, a missing route and sign-in', () => {
    for (const path of ['/', '/desk/abc', '/no-such-page', '/sign-in', '/settings']) {
      expect(proxy(request(path)).headers.get('content-security-policy'), path).toContain(
        "script-src 'self' 'nonce-",
      );
    }
  });

  it('turns the pages of Tusk’s own accounts into a page that is not found when they are off, and leaves them in standalone mode', () => {
    const rewrite = (response: Response) => response.headers.get('x-middleware-rewrite');
    const pages = ['/sign-in', '/sign-up', '/forgot-password', '/reset-password'];
    // Standalone mode, by default and when said.
    for (const value of ['', 'true']) {
      vi.stubEnv('TUSK_AUTH_LOCAL', value);
      for (const path of pages) expect(rewrite(proxy(request(path))), path).toBeNull();
    }
    vi.stubEnv('TUSK_AUTH_LOCAL', 'false');
    for (const path of pages) {
      expect(rewrite(proxy(request(path))), path).toMatch(/\/not-found$/);
      // Still a page with a policy: the page that is not found is sent like any other.
      expect(proxy(request(path)).headers.get('content-security-policy'), path).toContain('nonce-');
    }
    expect(rewrite(proxy(request('/')))).toBeNull();
  });

  it('in suite mode leaves only the two pages that send a person to core, whatever TUSK_AUTH_LOCAL says (RFC 0001 §1)', () => {
    const rewrite = (response: Response) => response.headers.get('x-middleware-rewrite');
    vi.stubEnv('TUSK_CORE_URL', 'https://sovereign.example.com');
    for (const value of ['', 'true']) {
      vi.stubEnv('TUSK_AUTH_LOCAL', value);
      for (const path of ['/sign-in', '/sign-up'])
        expect(rewrite(proxy(request(path))), path).toBeNull();
      for (const path of ['/forgot-password', '/reset-password'])
        expect(rewrite(proxy(request(path))), path).toMatch(/\/not-found$/);
    }
  });

  it('in suite mode sends someone with no session from /sign-in and /sign-up to core as a redirect, keeping where they were going', () => {
    vi.stubEnv('TUSK_CORE_URL', 'https://sovereign.example.com');
    const to = (path: string) => {
      const reply = proxy(request(path));
      return reply.status === 307 ? reply.headers.get('location') : null;
    };
    expect(to('/sign-in')).toBe('https://tusk.example.com/api/auth/sign-in/sovereign?returnTo=%2F');
    expect(to('/sign-in?returnTo=%2Finbox')).toBe(
      'https://tusk.example.com/api/auth/sign-in/sovereign?returnTo=%2Finbox',
    );
    expect(to('/sign-up')).toBe(
      'https://tusk.example.com/api/auth/sign-in/sovereign?prompt=create&returnTo=%2F',
    );
    // Another site is not a place to come back to.
    expect(to('/sign-in?returnTo=https%3A%2F%2Fevil.example')).toBe(
      'https://tusk.example.com/api/auth/sign-in/sovereign?returnTo=%2F',
    );
    // A failure from core is shown by the page, never sent back by itself; someone with a cookie is the page's to check.
    expect(to('/sign-in?error=sovereign')).toBeNull();
    const withCookie = proxy(
      new NextRequest('https://tusk.example.com/sign-in', {
        headers: { cookie: 'better-auth.session_token=x' },
      }),
    );
    expect(withCookie.status).not.toBe(307);
    // Standalone mode has its own pages.
    vi.stubEnv('TUSK_CORE_URL', '');
    expect(to('/sign-in')).toBeNull();
  });

  it('sends the other addresses of Home to the front one for someone with a cookie, and leaves them to the page for anyone else', () => {
    for (const path of ['/home', '/boards']) {
      const reply = proxy(
        new NextRequest(`https://tusk.example.com${path}`, {
          headers: { cookie: 'better-auth.session_token=x' },
        }),
      );
      expect(reply.status, path).toBe(308);
      expect(reply.headers.get('location'), path).toBe('https://tusk.example.com/');
      expect(
        proxy(new NextRequest(`https://tusk.example.com${path}`)).headers.get('location'),
        path,
      ).toBeNull();
    }
  });

  it('shows Home at the front address for a request with a session cookie, and keeps the address', () => {
    const rewrite = (response: Response) => response.headers.get('x-middleware-rewrite');
    for (const name of ['better-auth.session_token', '__Secure-better-auth.session_token']) {
      const signedIn = new NextRequest('https://tusk.example.com/', {
        headers: { cookie: `${name}=anything` },
      });
      expect(rewrite(proxy(signedIn)), name).toMatch(/\/home$/);
    }
    vi.stubEnv('TUSK_AUTH_LOCAL', 'true');
    // Only for the front address, and only for a cookie that is there: not for another page, an empty value, or a cookie of another name.
    expect(rewrite(proxy(request('/')))).toBeNull();
    expect(
      rewrite(
        proxy(
          new NextRequest('https://tusk.example.com/', {
            headers: { cookie: 'better-auth.session_token=' },
          }),
        ),
      ),
    ).toBeNull();
    expect(
      rewrite(
        proxy(
          new NextRequest('https://tusk.example.com/', {
            headers: { cookie: 'other=1; session_token=1' },
          }),
        ),
      ),
    ).toBeNull();
    expect(
      rewrite(
        proxy(
          new NextRequest('https://tusk.example.com/sign-in', {
            headers: { cookie: 'better-auth.session_token=x' },
          }),
        ),
      ),
    ).toBeNull();
    // A policy and a nonce are on it all the same.
    const signedIn = new NextRequest('https://tusk.example.com/', {
      headers: { cookie: 'better-auth.session_token=x' },
    });
    expect(proxy(signedIn).headers.get('content-security-policy')).toContain('nonce-');
  });

  it('does not make a page of an API: its answer is data, and has no nonce to leak', () => {
    for (const path of ['/api/health', '/api/sync']) {
      const response = proxy(request(path));
      expect(response.headers.get('content-security-policy'), path).toBeNull();
      expect(forwarded(response, 'x-nonce'), path).toBeNull();
    }
  });

  it('never trusts a nonce or a policy that the client sent', () => {
    const hostile = new NextRequest('https://tusk.example.com/', {
      headers: { 'x-nonce': 'attacker', 'content-security-policy': "script-src 'unsafe-inline'" },
    });
    const response = proxy(hostile);
    expect(forwarded(response, 'x-nonce')).not.toBe('attacker');
    const policy = forwarded(response, 'content-security-policy') ?? '';
    expect(policy).not.toContain("script-src 'unsafe-inline'");
    expect(policy).toContain(`'nonce-${forwarded(response, 'x-nonce')}'`);
  });

  it('sends HSTS over https only', () => {
    vi.stubEnv('TUSK_URL', 'https://tusk.example.com');
    expect(proxy(request('/')).headers.get('strict-transport-security')).toBe(
      'max-age=31536000; includeSubDomains',
    );
    vi.stubEnv('TUSK_URL', 'http://localhost:3000');
    expect(
      proxy(request('/', 'http://localhost:3000')).headers.get('strict-transport-security'),
    ).toBeNull();
  });

  it('upgrades insecure requests only where the app is served over https', () => {
    vi.stubEnv('TUSK_URL', 'http://localhost:3000');
    expect(
      proxy(request('/', 'http://localhost:3000')).headers.get('content-security-policy'),
    ).not.toContain('upgrade-insecure-requests');
    vi.stubEnv('TUSK_URL', 'https://tusk.example.com');
    expect(proxy(request('/')).headers.get('content-security-policy')).toContain(
      'upgrade-insecure-requests',
    );
  });
});

describe('what the proxy looks at', () => {
  const [matcher] = config.matcher;
  const matches = (path: string) => new RegExp(`^${matcher?.source}$`).test(path);

  it('is every request but the build’s static files and the icon, which cannot carry a nonce', () => {
    for (const path of ['/', '/desk/1', '/api/health', '/sign-in', '/shell', '/iconsx']) {
      expect(matches(path), path).toBe(true);
    }
    // The worker and the manifest are files, not pages, and carry no policy of a page.
    for (const path of [
      '/_next/static/chunks/a.js',
      '/_next/image',
      '/favicon.ico',
      '/icon.svg',
      // The app’s icons (the manifest’s `icon` is one), served to a launcher that has no session here.
      '/icons/icon.svg',
      '/icons/icon-192.png',
      '/sw.js',
      '/manifest.webmanifest',
      // An import's body may be far larger than the proxy buffers; the route adds the one header the proxy would.
      '/api/import',
    ]) {
      expect(matches(path), path).toBe(false);
    }
  });

  it('leaves out prefetches, which are not pages', () => {
    expect(matcher?.missing).toEqual([
      { type: 'header', key: 'next-router-prefetch' },
      { type: 'header', key: 'purpose', value: 'prefetch' },
    ]);
  });
});
