/**
 * Every page and route of the app, and who may use it (DESIGN.md §7). A route that is not here, or is here with a method it does not have, fails
 * `routes.test.ts`, so that a new endpoint cannot be added without saying who may call it, and a decision in this table cannot outlive the route.
 *
 *  - `public`: anyone, signed in or not. It shows nothing that belongs to an account. A public route that changes something says what stands in
 *    for a session in `because`, and the test refuses one that does not.
 *  - `account`: a signed-in account, and only its own data. A page asks `requireAccount()`; a route is wrapped in `accountRoute` (`route.ts`),
 *    which finds the session, checks `Origin` on a write and hands over the account id. The test holds both to it.
 *
 * The rest of the rules (what a role may do to a shared list) arrive with sharing, in phase 2.
 */
export type RouteAccess = { kind: 'public'; because?: string } | { kind: 'account' };

export interface RouteRule {
  /** The route as the app router spells it: `/api/lists/[id]`. */
  route: string;
  /** For an API route, each method it answers. A page has none. */
  methods?: Record<string, RouteAccess>;
  /** For a page. */
  page?: RouteAccess;
}

export const ROUTES: RouteRule[] = [
  // Pages
  { route: '/', page: { kind: 'public' } },
  { route: '/sign-in', page: { kind: 'public' } },
  { route: '/sign-up', page: { kind: 'public' } },
  // Only with mail (DESIGN.md §6): without it they are 404, like the routes under /api/auth that send and use the links.
  { route: '/forgot-password', page: { kind: 'public' } },
  { route: '/reset-password', page: { kind: 'public' } },
  // The page the service worker keeps (DESIGN.md §17.9): the same for everyone, with nothing of an account in it. Who is signed in is read on the device.
  { route: '/shell', page: { kind: 'public' } },
  // A published board: anyone with its address (DESIGN.md §14.6).
  { route: '/p/[token]', page: { kind: 'public' } },
  // The app, for someone signed in: the layout around it (`app/(app)/layout.tsx`) finds who, and each page asks for itself as well.
  // Settings (DESIGN.md §19): a page of its own, and a dialog over another page by an intercepting route at the same address.
  { route: '/account', page: { kind: 'account' } },
  // The app key (RFC 0001 §3.1): the recovery kit, shown once after the keys are made in standalone mode, and the address core's key release comes
  // back to in suite mode (`encryption.return` in the manifest). Each finds the session itself, outside the signed-in layout.
  { route: '/keys/kit', page: { kind: 'account' } },
  { route: '/keys/return', page: { kind: 'account' } },
  { route: '/desk', page: { kind: 'account' } },
  { route: '/w/[id]', page: { kind: 'account' } },
  // Home, the workspaces: the front address `/` shows it to someone signed in (the proxy rewrites it), and `/home` itself is sent back to `/`.
  { route: '/home', page: { kind: 'account' } },
  { route: '/inbox', page: { kind: 'account' } },
  { route: '/planner', page: { kind: 'account' } },
  { route: '/b/[id]', page: { kind: 'account' } },
  { route: '/b/[id]/c/[cardId]', page: { kind: 'account' } },
  { route: '/desk/[id]', page: { kind: 'account' } },

  // APIs
  // The one door nearly every write comes through (DESIGN.md §8.3): the account is the session's, and the server applies what a device sends only to it.
  { route: '/api/sync', methods: { POST: { kind: 'account' } } },
  // The one door every write to a workspace comes through (DESIGN.md §7.3): the account is the session's, and the permission is in the statement.
  { route: '/api/ops', methods: { POST: { kind: 'account' } } },
  { route: '/api/workspaces', methods: { GET: { kind: 'account' } } },
  { route: '/api/workspaces/[id]/members', methods: { GET: { kind: 'account' } } },
  { route: '/api/workspaces/[id]/boards', methods: { GET: { kind: 'account' } } },
  { route: '/api/cards/[id]/comments', methods: { GET: { kind: 'account' } } },
  { route: '/api/cards/[id]', methods: { GET: { kind: 'account' } } },
  { route: '/api/cards/[id]/carried', methods: { GET: { kind: 'account' } } },
  { route: '/api/boards', methods: { GET: { kind: 'account' } } },
  { route: '/api/settings', methods: { GET: { kind: 'account' }, PATCH: { kind: 'account' } } },
  // A device turns Web Push on or off for the signed-in account (DESIGN.md §25.2).
  {
    route: '/api/push/subscription',
    methods: { POST: { kind: 'account' }, DELETE: { kind: 'account' } },
  },
  // A device says when something is due, for a Desk the server cannot read (DESIGN.md §25.2): the instants only, the account the session's.
  { route: '/api/reminders/slots', methods: { PUT: { kind: 'account' } } },
  // The repository an account backs up to (DESIGN.md §21.2): the account is the session's, and the token is in one request and no response.
  {
    route: '/api/backup/connection',
    methods: {
      GET: { kind: 'account' },
      POST: { kind: 'account' },
      PATCH: { kind: 'account' },
      DELETE: { kind: 'account' },
    },
  },
  // Back up now (DESIGN.md §21.4): the account is the session's, at most once a minute.
  { route: '/api/backup/run', methods: { POST: { kind: 'account' } } },
  // The person knows what stays readable after their Desk got a key (DESIGN.md §21.3).
  { route: '/api/backup/confirm-key', methods: { POST: { kind: 'account' } } },
  // How the Desk is stored, and keeping its Desk key (RFC 0001 §3.2): the account is the session's, and the key is held wrapped under the app key.
  { route: '/api/encryption', methods: { GET: { kind: 'account' } } },
  // Moving a plain Desk, and a Desk of the old kind, to the Desk key (RFC 0001 §7.1, §7.2).
  { route: '/api/encryption/begin', methods: { POST: { kind: 'account' } } },
  { route: '/api/encryption/finish', methods: { POST: { kind: 'account' } } },
  { route: '/api/encryption/rewrapped', methods: { POST: { kind: 'account' } } },
  // Deleting the account (DESIGN.md §22): what it would do, and doing it with the password; the account is the session's.
  {
    route: '/api/account/delete',
    methods: { GET: { kind: 'account' }, POST: { kind: 'account' } },
  },
  // Where signing out of this session goes once the device has let go: core's sign-out for a session that came from core (auth.md §8), or
  // none. It reads only the session's own sign-in through core.
  { route: '/api/account/sign-out', methods: { GET: { kind: 'account' } } },
  // The salt of the sign-in value and whether a password stored before the package can still move (auth.md §4, §8.1): no secret, the
  // same for everyone. Absent, with a 404, without accounts of Tusk's own.
  { route: '/api/sign-in-salt', methods: { GET: { kind: 'public' } } },
  // The signed-in account's own wrapped keys in Tusk's vault (RFC 0001 §3.1), read and changed; the account is the session's, never the request's.
  // Absent, with a 404, in suite mode, where the keys are core's.
  { route: '/api/keys/content', methods: { GET: { kind: 'account' } } },
  { route: '/api/keys/links/[token]', methods: { GET: { kind: 'account' } } },
  { route: '/api/keys/me', methods: { GET: { kind: 'account' } } },
  { route: '/api/keys/people/[accountId]', methods: { GET: { kind: 'account' } } },
  { route: '/api/keys/vault', methods: { GET: { kind: 'account' }, POST: { kind: 'account' } } },
  { route: '/api/inbox', methods: { GET: { kind: 'account' } } },
  // What a person is told (DESIGN.md §16, task 8.7): the notices, how many are unread, and reading and dismissing them, all the session's own.
  { route: '/api/notifications', methods: { GET: { kind: 'account' } } },
  { route: '/api/notifications/unread', methods: { GET: { kind: 'account' } } },
  { route: '/api/notifications/read', methods: { POST: { kind: 'account' } } },
  { route: '/api/notifications/dismiss', methods: { POST: { kind: 'account' } } },
  { route: '/notifications', page: { kind: 'account' } },
  // The boards' part of the Planner (DESIGN.md §25.1): the signed-in person's own assigned cards in a range of dates.
  { route: '/api/planner', methods: { GET: { kind: 'account' } } },
  { route: '/api/boards/[id]', methods: { GET: { kind: 'account' } } },
  { route: '/api/boards/[id]/activity', methods: { GET: { kind: 'account' } } },
  { route: '/api/cards/[id]/activity', methods: { GET: { kind: 'account' } } },
  { route: '/api/activity', methods: { GET: { kind: 'account' } } },
  { route: '/api/boards/[id]/publication', methods: { GET: { kind: 'account' } } },
  { route: '/api/publications', methods: { GET: { kind: 'account' } } },
  // The server's part of an export (DESIGN.md §20.1): a board for anyone who may see it, a workspace for its owners, and the workspaces the person owns.
  { route: '/api/export', methods: { GET: { kind: 'account' } } },
  // The server's part of an import (DESIGN.md §20.2): into a workspace the person is in, or as workspaces of their own; one transaction, checked again here.
  { route: '/api/import', methods: { POST: { kind: 'account' } } },
  // A published board (DESIGN.md §14.6): anyone with the address. It changes nothing, shows the work and no people, and is limited per address.

  { route: '/api/boards/[id]/destinations', methods: { GET: { kind: 'account' } } },
  { route: '/api/boards/[id]/people', methods: { GET: { kind: 'account' } } },
  { route: '/api/boards/[id]/archived', methods: { GET: { kind: 'account' } } },
  { route: '/api/boards/[id]/version', methods: { GET: { kind: 'account' } } },
  { route: '/api/health', methods: { GET: { kind: 'public' } } },
  // The service worker's text (DESIGN.md §17.9): the same for everyone, the build's version and the names of its files, and nothing of an account.
  { route: '/sw.js', methods: { GET: { kind: 'public' } } },
  // The GitHub App (DESIGN.md §21.2): to GitHub to install it, and where GitHub sends the person back (the `state` must be their cookie's). Not found where no App is set up.
  { route: '/api/backup/app/install', methods: { GET: { kind: 'account' } } },
  { route: '/api/backup/app/callback', methods: { GET: { kind: 'account' } } },
  // What GitHub tells the app about the App: an installation was removed. Authenticated by the signature over the body alone.
  {
    route: '/api/webhooks/github',
    methods: {
      POST: {
        kind: 'public',
        because: 'a signature over the body, checked against the App’s webhook secret',
      },
    },
  },
  // What Sovereign tells the app (DESIGN.md §22): a person's session there ended, or they deleted their account. The signed token in the body is the credential, checked
  // against core's keys by the SDK; there is no session and no \`Origin\`. Absent, with a 404, where Sovereign sign-in is not set up.
  {
    route: '/api/sovereign/backchannel-logout',
    methods: {
      POST: { kind: 'public', because: 'a token signed by Sovereign, checked against its keys' },
    },
  },
  {
    route: '/api/sovereign/account-deleted',
    methods: {
      POST: { kind: 'public', because: 'a token signed by Sovereign, checked against its keys' },
    },
  },
  // Core asks for a person's part of their export (`signIn.export`): a signed token, checked by the SDK, a replay refused.
  {
    route: '/api/sovereign/export',
    methods: {
      POST: { kind: 'public', because: 'a token signed by Sovereign, checked against its keys' },
    },
  },
  // better-auth on `@sovereignfs/auth`: it checks `Origin` and the session cookie itself, and rate-limits sign-in (src/auth/auth.ts). It holds
  // signing in through core (/sign-in/sovereign, /callback/sovereign) and the move of a password stored before the package (/sv/move-password,
  // which opens no session). Absent, with a 404, when sign-in is off.
  {
    route: '/api/auth/[...all]',
    methods: {
      GET: { kind: 'public' },
      POST: {
        kind: 'public',
        because: 'better-auth checks Origin, the session cookie and the rate limit',
      },
    },
  },
];
