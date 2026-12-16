import { type NextRequest, NextResponse } from 'next/server';
import { hasSessionCookie } from './src/auth/cookie';
import { suiteStep } from './src/auth/suite';
import { edgeSettings } from './src/config/edge';
import { HSTS, contentSecurityPolicy, newNonce } from './src/security/csp';

/**
 * **Every page is sent with a Content-Security-Policy** with a nonce of its own (`src/security/csp.ts`), so every page is rendered per request, the
 * landing page too. The proxy makes the nonce and puts the policy on the request, where Next reads it and puts the nonce on the scripts and styles
 * it makes, and the layout puts it on the theme script (`x-nonce`); it puts the policy on the response too, where the browser enforces it. An API's
 * answer is data, with no page to protect, so it gets only the headers every response has (`next.config.ts`).
 *
 * It keeps the Edge discipline: no Node built-ins and no database. It only looks at the request, so a session is for the page to check, and a
 * proxy is never the only thing standing in the way (DESIGN.md §7).
 *
 * The service worker keeps one page, `/shell` (task 1.11), and answers a Desk address with it when there is no network. It is kept with the headers it was
 * sent with, so the nonce in its policy is the nonce on its scripts: it needs no fresh one. A page the worker builds itself ("needs a connection") carries a
 * policy of its own, which allows no script.
 */
const SIGN_IN_PAGES = new Set(['/sign-in', '/sign-up', '/forgot-password', '/reset-password']);
/** What suite mode has of them: the two pages that send a person to core, to sign in or to make an account there. Resetting a password is core's. */
const SOVEREIGN_PAGES = new Set(['/sign-in', '/sign-up']);

/** Set on the request the proxy rewrites `/` into, so that the page it is rewritten to is not sent back to `/` (which would be a loop). */
const HOME_MARK = 'x-tusk-home';

export function proxy(request: NextRequest) {
  const { secure, development, authLocal, authSovereign } = edgeSettings();
  // A published board is its own document with a policy of its own (`app/p/[token]/route.ts`): the proxy puts no nonce on it and no policy over it.
  const page =
    !request.nextUrl.pathname.startsWith('/api/') && !request.nextUrl.pathname.startsWith('/p/');
  const nonce = newNonce();
  const policy = contentSecurityPolicy({ nonce, secure, development });

  const requestHeaders = new Headers(request.headers);
  if (page) {
    requestHeaders.set('x-nonce', nonce);
    requestHeaders.set('content-security-policy', policy);
  }

  // Off means off (DESIGN.md §6): without Tusk's own accounts, their pages are not there (but, in suite mode, the two that send a person to core). A page cannot say so itself: the root loading state has already sent a 200 by the time it would, so the proxy answers with the
  // page that is not found, and its status.
  const path = request.nextUrl.pathname;
  const absent =
    !authLocal && SIGN_IN_PAGES.has(path) && !(authSovereign && SOVEREIGN_PAGES.has(path));
  // The front address is Home (the workspaces) for someone with a session cookie, and the address stays `/` (DESIGN.md §17.11). Only the cookie is looked at: it
  // cannot be checked here, and the page checks it and sends a forged one to sign in. The pages' own addresses for it (`/home`, and `/boards`, which it was
  // called) go to `/`, so that there is one address for it.
  const cookie = hasSessionCookie(request.cookies);
  if (cookie && (path === '/home' || path === '/boards') && !request.headers.has(HOME_MARK))
    return NextResponse.redirect(new URL('/', request.url), 308);
  // Suite mode (RFC 0001 §1): someone with no session cookie who opens `/sign-in` or `/sign-up` is sent to core here, as an HTTP redirect, since the
  // page has sent a 200 by the time it could. A failure from core (`?error=`) and someone with a cookie get the page, which shows the one and checks the other.
  if (authSovereign && SOVEREIGN_PAGES.has(path) && !cookie) {
    const query = request.nextUrl.searchParams;
    const step = suiteStep(
      false,
      query.get('error') ?? undefined,
      query.get('returnTo') ?? undefined,
      path === '/sign-up' ? 'create' : undefined,
    );
    if (step.kind === 'go') return NextResponse.redirect(new URL(step.to, request.url), 307);
  }
  const signedIn = path === '/' && cookie;
  const target = absent ? '/not-found' : signedIn ? '/home' : null;
  if (signedIn && !absent) requestHeaders.set(HOME_MARK, '1');
  const response = target
    ? NextResponse.rewrite(new URL(target, request.url), { request: { headers: requestHeaders } })
    : NextResponse.next({ request: { headers: requestHeaders } });
  if (page) response.headers.set('content-security-policy', policy);
  if (secure) response.headers.set('strict-transport-security', HSTS);
  return response;
}

/** Everything but the build's own static files, which are not pages and are the same for everyone (and cannot carry a nonce), and prefetches. */
export const config = {
  matcher: [
    {
      source:
        '/((?!_next/static|_next/image|favicon.ico|icon.svg|icons/|sw.js|manifest.webmanifest|api/import).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
