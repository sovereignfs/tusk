# Changelog

All notable changes to Tusk are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

Each version's section is also its GitHub release notes. It is written in the change that sets the version, dated that day, and a promotion
titled `Release vX.Y.Z` is refused without it (RELEASING.md).

## [Unreleased]

## [0.7.0] - 2026-12-19

**Before upgrading:** `TUSK_AUTH_LOCAL` takes only `true` or `false`, and `1` or `0` now stops Tusk at start: change it or remove it. An instance that
signs in through Sovereign and also had its own accounts now signs in through Sovereign only, and those accounts can no longer sign in: have their
people export what they keep in Tusk first (Settings, Data), and import it after signing in through Sovereign.

**Signing in through Sovereign needs `TUSK_ENCRYPTION_KEY`** now, and Tusk stops at start without it: an instance that adds Tusk with `sv apply` has
one already. Tusk also asks Sovereign for two more scopes, `keys` and `offline_access`, so run `sv apply` again to register them; people signed in
before give Tusk a token at their next sign-in through Sovereign.

**This version does not read data sealed the old ways, so bring it over by export and import.** Before upgrading, have everyone export what they keep
in Tusk (Settings, Data, Export) from the version you run now, which opens its own data however it is sealed. Then start this version on an **empty
database** and have each person import their file: it is encrypted in their browser as it comes in. This version stops at start-up while
`TUSK_DB_ENCRYPTION` is set (remove it), and while the database still holds data sealed under that setting's key or a Desk sealed with an age key of
someone's own, and says so; the database is left as it was. An import does not carry comments and activity (they stay in the file), published links or a
backup connection (make them again), and an archived board comes back open.

### Added

- **A key of your own for Tusk** ([RFC 0001](docs/rfcs/0001-the-suites-sign-in-and-encryption.md)): on an instance that runs alone, your password
  makes it the first time you sign in and opens it on every device after, and Tusk shows you a **recovery kit** once, the only way back if you forget
  your password. Through Sovereign, Sovereign gives it to Tusk. Your Desk is sealed with it (below); the next releases move boards onto it.
- **Keys handed on**, for workspaces and boards that are sealed (not yet switched on): someone added is let in as soon as anyone who holds the key
  has Tusk open, whether Tusk runs alone or through Sovereign; nobody sends anybody a link. Through Sovereign, Tusk keeps the token Sovereign gives
  each person, sealed, to ask Sovereign for the keys that needs.
- **Cards moved or copied between encrypted boards** are re-encrypted for where they land, in the background, by the mover's Tusk or, if that is
  interrupted, by the next editor who opens the board. A move to or from an encrypted board keeps the card's labels by name and colour, as before.
- **When someone's keys change** (usually because they reset their account), Tusk shares nothing new with them until you trust the new keys: it
  says so above the page, with **Trust the new keys** and **Not now**.
- **Removing someone from a board or a workspace asks first**, and says that what they already saw stays with them and nothing added from then on
  reaches them.
- **A new key when someone stops reading** a sealed workspace or board (removed, left, a board made private): the next time anyone who still reads it
  has Tusk open, it makes a new key and hands it only to those who still read. What they read before stays theirs.
- **New workspaces and boards are end-to-end encrypted:** only the people on them can read them, and the server keeps what they say as ciphertext. What
  an import makes is encrypted the same way. A workspace made plain before this version stays as it is until it is exported and imported.
- **Exports and backups of sealed boards:** an export is opened in your browser before it is saved, so the file you keep is plain. A backup holds
  sealed boards as they are stored, with your own records of their keys, and opens when you import it with your key, and not with anyone else's.
  Exporting a board or a workspace now saves the file from the page rather than from a link.
- **A sealed board can be published**: its address ends with its key after `#`, which your browser never sends to the server, and the page opens the
  board in the visitor's browser. When the board's key moves on, its address goes on working.
- A browser where your key is not open yet (signed in with a passkey, say) asks for your password to unlock it. Changing your password keeps it; after
  a reset, the recovery kit unlocks it once.

- **Your Desk is sealed for everyone**, in your browser, so that only you can read it, with nothing to turn on or save. A Desk you have already moves
  by itself the first time you open Tusk after the upgrade, in the background, and you can go on using it. It still opens offline on a device you
  have used. Boards are not sealed yet.

### Changed

- **Two ways to run, never both** ([RFC 0001](docs/rfcs/0001-the-suites-sign-in-and-encryption.md)): given a Sovereign core, Tusk signs everyone in
  through it; without one, it has its own accounts. Signing in or signing up on an instance with a core goes straight to Sovereign, and making an
  account there is Sovereign's sign-up. An instance set up with both says once at start-up which settings it ignores.
- `TUSK_AUTH_LOCAL` is on by default when there is no core. An instance with no way to sign in stops at start, saying so.
- A published board's page has a script, allowed by the page's nonce and nothing else. An address that leads nowhere is the not-found page, with
  `noindex`, answered with a 200 rather than a 404.
- On `@sovereignfs/auth` 0.8.0, `@sovereignfs/sdk` 2.13.0 and `@sovereignfs/ui` 0.111.2, with better-auth 1.7.30 and Next.js 16.5.

### Removed

- Linking a Sovereign account to an account of Tusk's own, in Settings, Security, and unlinking it.
- The offer of an age key of your own, after sign-up and in Settings, Data: every Desk is sealed now. Forgetting the key on one device is signing out
  of it. A Desk sealed with an age key is no longer read at all, and is brought over by export and import (above).
- **Operator-key encryption** (`TUSK_DB_ENCRYPTION`) and its `encrypt-data` tool: everything is sealed in people's browsers instead, under keys the
  server never has. `TUSK_ENCRYPTION_KEY` stays, for the credentials Tusk keeps.

### Fixed

- A sign-in through Sovereign whose ID token is signed by a key Sovereign does not publish is refused (the SDK now checks the signature).
- Deleting your account removes the session's cookie from the browser too.
- Someone who cannot see a sealed board is answered "not found" for anything they send about it, as for any other board, rather than being told it
  is sealed.
- A card opened at its own address shows its checklist once the board's keys arrive, instead of "Waiting for its key".
- A Desk card's new title or description is no longer lost when you go back into the field straight after leaving it: the field
  keeps what you typed until it is saved on the device.

## [0.6.0] - 2026-11-23

**Before upgrading:** take a backup. Every session open at the upgrade ends, and each person signs in once more. The move of the sign-in's tables
happens by itself at the first start and cannot be undone: an older Tusk cannot read them after it. `TUSK_CORE_URL` is the instance's own address
with no path (`https://sovereign.example.com`); one ending in `/api/auth` now stops Tusk at start, naming the variable. The core it is registered
with must let it come back to `/sign-in` after signing out (the manifest's `postLogout`).

### Changed

- **Sign-in is the suite's `@sovereignfs/auth`**, not better-auth configured by hand: the same rules as Sovereign itself and every app, and its
  tables. **The password never reaches the server any more**: the page sends a value it derives from it. A password stored by an earlier Tusk
  moves across at its next sign-in, for 90 days after the upgrade; after that, it is reset by mail, or by a link the operator makes.
- The sign-in, sign-up and new-password pages are the design system's forms. A password's length is checked on the page.
- **Signing in through Sovereign** follows the person's Sovereign session: an hour after it was last checked, it is checked again on the next page,
  and ends if they have signed out there. Signing out of it goes through Sovereign, which decides whether it signs them out there too. A notice from
  Sovereign that one of its sessions ended ends only the sessions that came from it.
- `TUSK_AUTH_SIGNUP` is for Tusk's own accounts: whoever Sovereign signs in gets an account, closed or not.
- Linking a Sovereign account in Settings, Security asks for the password first; the Sovereign account may have another address, as long as no
  other account here has it. Unlinking it asks for the password too, instead of a sign-in in the last ten minutes.
- Signing in with an address not yet confirmed no longer sends another link by itself; the sign-in page offers **Send the link again**.
- A sign-up refused because sign-up is closed is answered with 422, the package's answer, rather than 403.
- A passkey signs in only when the device unlocks it with a PIN or biometrics, as the suite requires: one made on a device that did not ask
  for either no longer signs in, and the password does.
- Turning the authenticator app on needs a confirmed address, which without mail no account has: on an instance with no mail it can no longer be
  turned on, and Settings says why. One already on stays on.
- Changing the password, the authenticator app's steps and deleting the account send the sign-in value made from the password, as signing in does.

## [0.5.0] - 2026-11-22

### Added

- Core's export of a person now holds their Tusk data: Sovereign's "Your data" download includes their Desk and every workspace they own, as Tusk's own "Everything" export has them. A Desk sealed with a key of the person's own stays sealed in it; Tusk's own export is the one that opens it. Needs core 0.126.0 or later, which the manifest now asks for.

### Changed

- The service worker, the web manifest and the worker's registration are the suite's, from `@sovereignfs/pwa`. A new version of Tusk is announced with a Reload button instead of waiting for every window to close. With no connection, every page opens the Desk's offline screens, and a page they cannot show (a board, the Inbox, Settings) says it needs a connection there; before a first visit has kept them, the suite's offline page says so. Reminders, notifications and the wake work as before. Nothing of a person is kept in a cache.
- On the suite's current packages: `@sovereignfs/sdk` 2.11.0, `@sovereignfs/ui` 0.105.0, `@sovereignfs/manifest` 0.4.0 (manifest 5) and `@sovereignfs/create` 0.27.1, whose shared rules are now in `AGENTS.md` and `CONTRIBUTING.md`. Tusk keeps its own `Dockerfile`, `.dockerignore` and Compose setups, for its three databases.

- 2026-11-18

### Added

- Opened from Sovereign's launcher, or from any link to it, an installed Tusk now opens as itself on desktop Chrome and Edge and on Android Chrome, on the page the link names, rather than in a browser view. On an iPhone, an iPad and in Safari the link opens a browser view, as before.

## [0.3.0] - 2026-11-11

### Changed

- A board's tile no longer writes the first letter of its name on the coloured band: the band is the colour alone.
- The Desk's tile on Home now shows how many cards are overdue beside the open and due-today counts ("115 open · 1 due today · 3 overdue"), in the error colour while there are any. A card due today at a time that has gone counts as overdue, and none is counted twice.

## [0.2.1] - 2026-11-08

### Added

- A bell beside your avatar: it shows how many notices you have not read, and opened, lists the latest with an icon for each kind, how long ago, and a dot while unread. Open one to read it and go to its card, dismiss one, "Mark all read", "Clear all", or "View all" for the page at `/notifications`. Read and dismissed are kept for each notice, and the same on every device.
- A card can have an end after the time it starts at ("Until" in the due date picker), on your Desk and on boards: "Today, 9:30 AM – 10:15 AM". The Planner draws such a card as long as it is, and the free slots between cards are the real free time. An end travels in an export, an import and a backup; a file from before it has none.
- The Planner (`/planner`): a feed of days, before and after today, of the cards that have a date and are yours: your Desk's (from every list, read from this device, so a Desk with a key of its own is in it) and the board cards assigned to you. It opens on today, scrolls both ways without end, and folds a long run of empty days into one row that opens when tapped. Each day shows the cards with no time first, then by time, with a line for now on today; a Desk card opens over the feed, a board card on its board, and coming back returns to where you were. Tap an empty day, "Add a card" at the end of a day, or the dashed slot between two timed cards to add a card there, with its date (and time) filled in; on a phone, the footer's new card on the Planner is due today. A card that repeats shows its next days as lighter cards with the repeat mark, as far as you scroll; they are worked out from the rule, and opening one opens the card that is there. The boards' part needs a connection; without one your Desk is still shown.
- Reminders for a Desk sealed with a key of your own. The server cannot read such a Desk, so your device tells it only _when_ a card is due (a time, with no card and no count) and the server wakes the device then: email and the bell say "You have cards due", and a device you choose in Settings, Notifications can name the card in the notification (it keeps the Desk's list keys where Tusk's service worker can read them, until you turn it off, lock the Desk, forget the key or sign out). A device not opened for 14 days stops getting them, and a sealed Desk has no daily brief.
- A daily brief ("3 due today · 2 overdue") at the time you choose, in your own time zone, and a reminder when a card is due, at its time, for your Desk and for cards you are assigned to. Each is written to your Inbox and sent by the channels you have. A quiet day sends no brief, and a card changed to another time reminds you again.
- Settings, Notifications has what leaves the app: a daily brief and its time, a reminder when a card is due, email, and which Inbox notices are also sent. Each shows only where this server can deliver it (mail, push keys or a Sovereign core), and says why not where it cannot. Inbox notices of the kinds you pick are now sent by email, to a Sovereign core's bell when you sign in through one, and by Web Push to the devices you turn it on from (the operator sets `TUSK_VAPID_*` and `TUSK_ENCRYPTION_KEY`).
- On a phone, the footer's Today (what is overdue, due today or starred) and Review (every open card, least recently reviewed first) go through cards one at a time: swipe or press Done, Cancel (with Undo, and a repeating card skips to its next), Dismiss (Today: hide until tomorrow, with Undo; Review: skip) and Star. A pass can be stopped and carried on, on any device.
- On a phone, a card is reordered by pressing its handle and dragging, a long press chooses it, and swiping a row aside shows Done and Delete (Delete can be undone).
- On a phone there is a footer: Desk, Boards, Planner and Inbox, with an action button in the middle that offers what fits where you are (a new card into the list you are looking at, a new list, a new board, a new workspace).
- On a phone the Desk is a carousel of its lists: swipe between them, the address follows (a reload comes back to the same list), and a link to a list moves it. A board's lists have an address too, `?list=`, so a reload or a shared link opens on the list you were reading.
- Operator-key encryption: with `TUSK_DB_ENCRYPTION=on` and `TUSK_ENCRYPTION_KEY`, the server seals the content of every Desk and every workspace (names, titles, descriptions, checklist items, comments, label names, and what activity and notices say) before it is stored, so a copy of the database holds none of it. The operator can still read it, personal keys are not offered, and backups are plain. The server never converts silently: it stops at start-up, naming where, if the setting and the stored data disagree or content is sealed under a key it was not given, and `node tools/encrypt-data.mjs status | seal | open` (`pnpm encrypt-data` in development) moves the data in batches and can be run again. A new key is given beside the old one as `TUSK_ENCRYPTION_KEY_PREVIOUS` and the content is moved at start-up. Before this, `TUSK_DB_ENCRYPTION=on` stopped the server.

### Changed

- **A secret given both as `NAME` and as `NAME_FILE` now stops the server** (`TUSK_AUTH_SECRET` and `TUSK_AUTH_SECRET_FILE`, say), naming the two, as Sovereign's `contracts/env.md` §3 says. Before, the file won without a word. Set only one. Settings are now read through `@sovereignfs/config` 0.1.0; every name and default is the same, and only secrets take the `_FILE` form.
- `@sovereignfs/ui` 0.92.0. Nothing looks different: the sidebar's and the footer's icons are now the design system's own, and pages import it directly.
- **Hosted on a Sovereign instance, sign-up is open without being set.** With a core as the only way in, `TUSK_AUTH_SIGNUP` now defaults to `open`, since the core already decides who may sign in; before, every operator had to set it, or only the first person got in. With local sign-in on, the default is still `closed`, and `TUSK_AUTH_SIGNUP=closed` keeps an instance closed.
- Text is a step smaller on a computer (the body is 14px, not 16px), so lists and cards fit more on the screen. A phone and a touch screen keep the larger size.
- **The port is now 3002** (`sovereign.manifest.json`), in the image, the Compose setups and `pnpm dev`, so Tusk, Fjord (3001) and a Sovereign core (3000) run side by side on one machine. A Sovereign instance reads the port from the image and needs nothing. Run on your own, change `-p 127.0.0.1:3000:3000` to `-p 127.0.0.1:3002:3002` (or keep the outside port: `-p 127.0.0.1:3000:3002`), and the reverse proxy's upstream with it.
- The Inbox is now the cards assigned to you and nothing else: what you are told moved to the bell and `/notifications`, and the Inbox in the sidebar no longer carries a count (the bell has it). Opening a screen no longer marks notices read: you read one by opening it, or all by saying so.

## [0.1.0] - 2026-11-07

### Added

- The repository's conventions: licence, contributing guide, pull request template and dependency updates.
- Formatting with Prettier, linting with ESLint, and tests with Vitest.
- Continuous integration, which runs only what a change can affect.
- Settings are read in one place and checked at start-up: the server stops, naming the setting and never its value, on a wrong address, a partial set of related settings, or an SMTP host with no sender. `.env.example` lists every setting.
- The database, in three forms: an sqld service (the default), a SQLite file and PostgreSQL, chosen by `TUSK_DB_DIALECT`. The server provisions and migrates it when it starts, waits for one that is still starting, and does not start if it cannot. `/api/health` answers only when the database does.
- Migrations generated from a schema per dialect with `pnpm db:generate`, and checked in CI.
- The frame of every page: a header with the app's mark and name, in light and dark and at a phone's width, with pages for a missing or failed route. Typeface and colours come from the design system, and a test refuses a literal colour, an undefined token or a typeface of the app's own.
- Every page is sent with a Content-Security-Policy that has a nonce of its own, with no inline script, handler or `eval` allowed and nothing third-party; every response has the hardening headers, and HSTS over https.
- A runner for background work inside the web process, safe when several processes share a database, switched off in all but one with `TUSK_WORKER=off`, and stopped on SIGTERM.
- Browser tests with Playwright, in Chromium and WebKit, on each database form.
- One image on Debian, not root, with the three ways to run it (an sqld service, a file, PostgreSQL) and a README, and a check that brings each up from nothing, restarts it, and stops it on SIGTERM. Published images carry provenance.
- Local sign-in: the first account is made with an email and password and signs the person in, and later sign-ups are refused by the server unless `TUSK_AUTH_SIGNUP=open`. Sign-in is limited per address, a request from another site is refused, and a wrong password reads the same as an address with no account. With `TUSK_AUTH_LOCAL` off, `/sign-in`, `/sign-up` and `/api/auth` answer 404. The header has a menu with Sign out.
- The sync endpoint, `POST /api/sync`, which a device sends its changes to and pulls what changed from: a change is applied once however often it is sent, only to the signed-in person's own rows, in an order every device agrees on. Nothing in the app uses it yet.
- Signing out removes that person's Desk from the device, after sending what it can and asking before it throws away what it cannot; it needs a connection, so that no one else can use the session. A session that ends elsewhere shows sign-in and no data at the next sync, and keeps what was changed on the device for when the same person signs back in.
- The app for someone signed in: a header, a sidebar of lists with their colour and count of open cards, and a right-hand column that opens for a card and closes without adding a step to go back through. It reads from the device, so it shows at once with or without a network. On a phone the sidebar is left out until the mobile layout.
- Lists: the first visit makes _Backlog_, a + in the sidebar adds a list (also with no network, and it is sent when the connection comes back), and lists are dragged into order, which changes one row. A list that is not there says so and leads back.
- The front address is a page that says what Tusk is, with a way to sign in, for someone who is not signed in, and their first list for someone who is.
- Cards: add one by typing and pressing Enter (it goes to the top and the cursor stays), tick it off, open it in the right-hand column to change its title and description (saved as you leave the field), and delete it with ten seconds to undo. All of it works with no network and is sent when the connection comes back.
- Checklists: items in a card's detail, each with a tick and a title, with a ring on the card's row showing how far through it is. Ticking a card ticks its open items, and leaves the time of those already done; ticking the last item does not tick the card.
- Cards and checklist items are dragged into order, which changes one row, and by keyboard: Space lifts a row, the arrows move it, Space puts it down.
- Deleting a card takes its checklist with it, and Undo brings back exactly those, not one that was deleted before.
- Deleted cards, items and lists are removed for good after seven days, and a device that was away learns of it the next time it connects; one that was away for more than ninety days starts again from what the server holds, after sending what it had changed.
- A list can be sorted by the order you made, date created, due date or title, and the choice is remembered for that list on every device; under any sort but your own order a card cannot be dragged. The Completed section opens and closes as you left it, can be hidden with _Active_, and has _Delete completed_, with Undo.
- A card can be moved to another list from its detail (its checklist stays with it), and starred with a star on its row or in the detail.
- Sign-in through a Sovereign core: set `TUSK_CORE_URL`, `TUSK_CORE_CLIENT_ID` and `TUSK_CORE_CLIENT_SECRET` and the sign-in page offers "Sign in with Sovereign", alone or beside a password. A person is the account their Sovereign identity says; a Sovereign login whose address is a local account's is refused until the two are linked from a signed-in session, and the server starts, and local sign-in works, when the core is down.
- A local account can link Sovereign from Settings > Security, when the Sovereign account uses the same email address, and can unlink it (after a recent sign-in) as long as it has another way in. An account that came in through Sovereign alone has no password, authenticator app or passkeys to manage, and deletes itself on a recent sign-in instead of a password.
- Sovereign can sign a person out of Tusk everywhere, and delete their Tusk account when they delete theirs, by signed notices Tusk checks against its keys (`/api/sovereign/backchannel-logout`, `/api/sovereign/account-deleted`). `sovereign.manifest.json` is now complete, so a Sovereign instance can host Tusk (`sv app add`): see `deploy/README.md`.
- Where whoever runs Tusk has registered a GitHub App, Settings > Data > Backup offers _Connect with GitHub_: the person installs the App on one private repository and Tusk keeps no token, asking GitHub for a short-lived one each time. Removing the App or the repository on GitHub disconnects it. Connecting with a token still works.
- On a phone, the sidebar and the Desk's lists are in a drawer the header's button opens, a card opens as a page of its own, a board's lists scroll sideways and stop at each, and the card's dialog fills the screen. The addresses and the data are the same at every width.
- Accessibility: every page is checked with axe in light and dark, on a desktop and a phone, in both browsers; a drag of a list, a card or a checklist item by the keyboard says what it picked up and where it is (it used to read out an id), and the header's name, a list's handle and the due-date and repeat buttons are named by what is drawn on them.
- The README lists every setting and what it does, and there are pages for the people who use Tusk on encryption, workspaces and who sees what, publishing, and backups and restoring.
- Tusk has a logo: an elephant with its tusk, in the header, on the sign-in pages, and as the app's icon (a light elephant on a dark tile) when it is installed or bookmarked.

### Changed

- Home and the sidebar: Home (`/`, signing in lands there) is the workspaces page, titled _Workspaces_, with _Pinned_ (the Desk first), _My workspaces_ and _Shared with me_, and no Desk lists beside it. The sidebar's entries are Home, Desk and Inbox; the Desk's lists stand beside the Desk and the Inbox only. The sidebar is full on Home and a rail everywhere else, where it shows a +, a divider and an icon for each workspace (`folder-kanban`); the header's `menu` button hides it, and the button at its foot (`panel-left-close`, `panel-left-open`) narrows and widens it. `/boards` now sends to `/`. The name in the header is larger.
- Home: the window's title is _Home_ and the page starts with _Pinned_ (the page's own title is for a screen reader only), then _My workspaces_ and _Shared with me_, titled in small muted capitals. It takes the whole width of the content with the padding of the frame and no more; the Desk's tile is the size of a board's tile; a workspace's board count is beside its name, and its avatars and gear are at the right; and the sort of _My workspaces_ is four options to press (Title (A-Z), Created first, Created last, Recently updated), not a menu. The full sidebar is 280px.
- A board looks as the legacy kanban's did: a header bar with its title at the left, the search in the middle with an icon, and who is on it, a Share button and the menu at the right; the lists are white panels with a soft shadow on a tint of the board's colour that fills the page, and the page goes to the edges of the content. The workspace's name is no longer a link in the header (the sidebar has each workspace). The colour fills the page's height; a list that has more cards than fit scrolls inside itself, with its header and "Add a card" in view; and a card has no menu button: its menu (Clone, Archive) opens on a right-click, or the keyboard's menu key, where the pointer is.
- The header carries a wordmark, _tusk._, in place of the logo and the name (the elephant stays on sign-in and in the app's icons).
- The Planner has its place in the sidebar, between the Desk and the Inbox (`calendar-days`), at `/planner`, which is a blank page until the Planner is built. The Desk's icon is `list-todo`, and the way to make a workspace is a + after the workspaces, in a rail and in the full sidebar, and no longer before them.
- Workspaces: made from the + in the sidebar, listed under _My workspaces_ (and _Shared with me_, for those a person is in), renamed by an owner, and deleted by typing the name, which takes every board and card in it. A workspace that is not yours is the page for what is not here.
- The server has the tables of workspaces, boards and cards, and one door for writing to them, `POST /api/ops`: an operation with its permission in the statement that does the work, answered the same whether the thing is not there or is not yours. Nothing in the app uses it yet.
- A workspace's people: owners add a person by the exact email of an account that exists here, make others owners, and remove them; anyone can leave; a workspace always keeps an owner. Removing or leaving takes the person off the workspace's boards and unassigns them, and their comments stay. Adding by address is limited to 30 an hour for each account. All of it is in the workspace's settings, from the gear on its page.
- Boards: a workspace shows its boards as tiles and has a tile to create one, with a name and any colour. A board is made with a _Backlog_ list; its members add lists, rename them, drag them by their header or move them from the menu, and delete them after being told how many cards go with them. A change shows at once and is undone if it is refused. The board reads again when it was changed from elsewhere, within 20 seconds or when you come back to it, and says it needs a connection when offline.
- The boards page: the Desk as a tile with its open and due-today counts (there offline), then each workspace with its people, a gear for its settings, its boards and a tile to create one; archived boards are behind _Archived_. The order of your own workspaces (name, date created, recently updated) is saved with your account and is the same on every device.
- Cards on a board: add a card at the top of a list (from the column or the list's menu), drag it by its whole tile within a list or to another, move it with the keyboard (Space, arrows, Space), archive it from its menu, and restore it to its place or delete it for good from _Archived cards_.
- The card dialog: a click or Enter on a card opens it over its board, at its own address, so it can be linked to and reloaded. The title and the description save as you leave them and the card behind follows at once; a title emptied goes back to the one it had; the card can be archived from it. Closing it replaces the address.
- A board's menu: Settings (name, description and any colour), Archive and Restore, and Delete, which asks for the board's name. An archived board is read-only for everyone, its owners included, until it is restored. They are for a board's owners and the workspace's owners.
- Sharing a board: the board's people are avatars in its header, which open a Share dialog. A board's owners and the workspace's owners set who can see it (everyone in the workspace, or only its people and the workspace's owners), add people from the workspace, give roles and remove people; anyone on it can leave. A viewer of a public board joins it with one click and can then change it.
- One idea of "today", the same on the Desk and on boards and in any time zone, and your account keeps the time zone your browser reports (updated on the next load if you move).
- Due dates and times, on the Desk and on boards, from one picker: Today, Tomorrow, Next week, a calendar, and a time once there is a date. They show as Today, Tomorrow or the day, in your own time form, and in red when overdue. A time cannot exist without a date.
- Labels: each board has its own, of any colour, with a name or without. Put them on a card from its dialog (a tick for each, and make, edit or delete from there or from the board's settings); a card's tile shows them as small bars of colour, and the dialog as chips with the name in black or white. Deleting a label takes it off every card.
- Assignees: a card is assigned from its dialog to members of its board, shown as avatars on its tile. Only a member of the board can be assigned, and being assigned by someone else leaves a notice for the Inbox (none when you assign yourself).
- A checklist on every card, in its dialog: add items (the cursor stays for the next), tick them, edit them in place, drag them into order or move them with the keyboard, and delete them. A progress bar shows in the dialog and "2/5" on the card's tile, which follows at once.
- Comments on cards: written in the card's dialog, newest first and a page at a time, shown as text with their line breaks. Only the author edits a comment, and the author or a board's owner deletes it. The card's tile shows how many there are. The card's assignees and its maker are sent a notice (never the author).
- The Inbox: notices for being assigned a card, a comment on a card you made or are assigned to, and being added to a workspace or a board, grouped by day, each opening what it is about; and the cards assigned to you across your boards by due date. The sidebar's Inbox entry counts what you have not seen, on every device. Settings > Notifications turns each kind on or off. Notices are kept 90 days, at most 500.
- Activity: what happened on a board, by whom and when, in plain sentences ("Ana moved Fix login from Backlog to Doing"): a dialog from the board's menu, a tab in each card, and your own in Settings > Activity. It reads the same after a card is renamed, and stays after a card or list is deleted.
- Moving and cloning cards: a card is moved from its dialog to another list, or to a list of another board of the workspace that you are a member of, taking its comments, checklist and history with it; its labels are matched there by name and colour, and the dialog says who is taken off it. A card can be cloned from its dialog or the tile's menu: a copy below it, with the checklist unticked, and no comments.
- Search on a board: a field in its header filters the cards as you type, by title, label and assignee; case and accents do not matter ("é" finds "É"), a line says how many cards are hidden, `/` goes to the field and Esc clears it. Nothing can be dragged while a search is on.
- Publishing a board: its owners give it a public, read-only address from the Share dialog. Anyone can open it without signing in and sees the board, its cards, labels, due dates and checklists, and none of the people, comments or activity. Unpublishing takes the address away for good; publishing again makes a different one. Your published boards are listed in Settings > Data.
- Overdue on the Desk: a card is overdue from its time, in your own time zone (a date with no time, from tomorrow), and under Custom order what is overdue or due today floats to the top without changing anyone's order. A new Overdue choice beside All and Active shows only what is overdue.
- Starred on the Desk: a list's Show control gains Starred, which shows only its open starred cards. The choice (All, Active, Starred, Overdue) is now kept with the list and on your other devices. Taking the star off a card while Starred is on removes it from view without moving it.
- Search on the Desk: a field at the top of the lists column finds cards by title, description and checklist item as you type, ignoring case and accents, with every word needing to be found. The results show where each card is and the checklist items that matched, newest change first. It runs on your device, so it works offline, and what you type is never treated as a pattern.
- Choosing several cards on the Desk: hold ctrl (or cmd on a Mac) and click a card to choose it, then click more; a bar offers Complete, Move to list, Delete and Cancel for all of them at once. A repeating card completed this way makes its next, and one Undo brings back everything a delete took.
- Keyboard shortcuts on the Desk and on boards: n adds a card, / searches, j and k (or the arrow keys, once a card is focused) move between cards, e completes the focused card on the Desk, Enter opens it and Esc closes. ? lists them. They do nothing while you type in a field, or with ctrl, cmd or alt held.
- Tusk can be installed as an app, on a computer or a phone (Settings says how on an iPhone), and then your Desk opens with no connection, from what is on your device. Boards, the Inbox and Settings say they need a connection. The app keeps only its own files and one page that holds nothing of you; your cards stay on your device and are cleared when you sign out.
- Working offline is documented (`docs/working-offline.md`): what your Desk does with no connection, what needs one, and where it stops. Opening and closing a card no longer asks the server for anything, so it is quicker online and works offline. A board you have open goes read-only the moment your connection drops, and says why.
- Export: Settings > Data saves your Desk, or everything (your Desk and the workspaces you own), as one JSON file; a board's menu exports that board, and a workspace's owners can export the workspace. Your Desk exports even with no connection. People appear by name and address, never by id, and the file holds no link, key or password.
- Import: Settings > Data reads a file made by Export, says what is in it ("your Desk: 3 lists, 40 cards; 1 workspace, 4 boards") and asks before adding it. It always adds, so importing twice makes two copies. Your Desk imports even with no connection; a board goes into a workspace you choose, and people who are not in that workspace are not assigned. A file that is not right is refused whole, saying where, and nothing is changed.
- Import also reads the file the Sovereign Tasks plugin saves: its lists become Desk lists and its tasks cards, subtasks become checklist items, notes the description, favourites stars, and repeats are kept where their rule can be read. Before anything is written it lists what it changed or could not carry (saved views, assignments, a repeat it could not read, titles cut to the limit).
- For operators: `TUSK_ENCRYPTION_KEY` (32 random bytes, in base64 or hex) is now checked when the server starts, and is what will seal a repository's token for backup. To change it, set the new key and put the old one in `TUSK_ENCRYPTION_KEY_PREVIOUS`; the server moves what is kept to the new key when it starts. It stops, naming the key, if something kept needs a key it was not given.
- For operators: `TUSK_GITHUB_API_URL` names GitHub's API for a GitHub Enterprise Server (default `https://api.github.com`). It must be https, or http on localhost, and the server will not start with one that is not.
- Backup to git, connecting: Settings > Data can connect one private GitHub repository with a fine-grained token (address as `owner/name` or its GitHub address). It is checked before anything is kept: the token is accepted, can see the repository and write to it, the repository is private and has something in it, and each refusal says what to do. A token that can reach other repositories is accepted with a warning. The token is kept sealed under the server's key and shown nowhere; Disconnect deletes it and leaves the repository alone.
- Backup to git, Back up now: with a repository connected, Settings > Data has **Back up now**, which writes your Desk and the workspaces you own as one JSON file to `tusk/<date>_<time>.json` (UTC) in the repository, as a new commit on its default branch with nothing else in the repository touched, and links to it. The repository is checked again each time and nothing is written if it has become public. At most once a minute.
- Backup to git, automatic: Settings > Data can make backups automatically, every hour, 6 hours, day (the default) or week. An automatic backup only writes a new file when something has changed since the last one (your Desk, or a workspace you own), and Settings shows when it last checked and when it will next. Back up now always writes.
- A backup that fails says so: Settings > Data shows why, in words and with what to do. A failure that will mend itself (GitHub unreachable, asking to be left alone) is tried again at the next time. One that will not (a token that no longer works, a repository that is gone, made public or empty) stops the automatic backups, tells you once in the Inbox, and the backups start again when you back up now, connect again or choose automatic again.
- Delete account: Settings > Data can delete your account with your password. It first says what goes: your Desk, your account and the token saved for backups; workspaces you alone own pass to the member who has been in them longest (who is told in their Inbox) or are deleted if nobody else is in them; you are taken out of the rest. Your comments and the cards you made stay on boards that carry on, shown as "Deleted account". Your backup repository is not touched.
- Email, when the server has an SMTP server (`TUSK_SMTP_HOST`, `_FROM`, and a user and password if it needs them): a new address is confirmed by a link before its first sign-in, and the link signs you in; a forgotten password is reset from the sign-in page by a link that can be used once, and using it signs you out everywhere else. Without it, nothing changes: no confirmation, no reset, and those pages and routes are not there.
- Settings > Security has an authenticator app (scan a code or type a key; ten single-use backup codes; it is on only once a code from the app has worked; turning it off or making new codes asks for your password) and passkeys (add, name, rename, remove; one signs you in with no password, on this address). Signing in with the app asks for a code after the password.
- A key for your Desk: the Desk offers, once, to be yours alone. Create a key (you must download it and say you saved it: nobody can recover it), use a key you already have, or Skip. On a device that does not have the key the Desk shows nothing of itself and asks for it, once, until you sign out; boards and the Inbox are unaffected. Settings > Data says where this device stands. The Desk's content is now sealed on a Desk with a key: titles, descriptions, dates, repeats and lists' names and colours are ciphertext on the server, and a card's checklist and repeat move with it to another list. A Desk that already has things in it can be moved to a key of your own from Settings > Data: it is sealed in the background while you use it, carries on if you close the page, and finishes only when nothing is left in the clear; changes made on a device that had been away are sealed, not lost. For operators: `TUSK_DB_ENCRYPTION=on` (the operator's own encryption) is not built yet, so the server refuses to start with it rather than say it encrypts when it does not.
- Backups and exports of a Desk with a key of its own: the backup file holds your Desk as ciphertext with its wrapped keys and says so, restoring it needs your key (import says when it is missing, or is another), and the Desk is imported again under new ids and sealed again. Backups wait while the Desk is being sealed, and then until you confirm that the files already in your repository stay plain. Exporting says that the file you save is not sealed.
- Repeating cards on the Desk: a card can repeat daily, on weekdays, weekly, monthly, yearly or by a custom rule (every N days, weeks, months or years, on chosen weekdays, ending never, on a date or after N times), set from its detail. Ticking it makes the next, due after today, with its checklist unticked; two devices that tick it make one. Does not repeat stops it. Changing a repeating card's date moves the repeat with it (a weekly card moved to a Tuesday repeats on Tuesdays), and clearing the date ends it; renaming or editing it applies to the occurrences still to come, never to the ones you have done. Unticking a card you ticked by mistake takes away the next one, as it was. If you had changed the next one it stays, and the card you reopened becomes a one-off. Moving a repeating card to another list moves the repeat, and deleting one can be undone with it still repeating.

- The app is called **Tusk**, not Tasks. Every setting is `TUSK_…` (it was `TASKS_…`), the databases are `tusk` and `tusk_auth` (files `tusk.db` and `tusk_auth.db`), the session cookie is `tusk.session_token`, the database kept in the browser is `tusk-desk-<account>`, and the image is `ghcr.io/sovereignfs/tusk`. Nothing was released under the old names, so there is no alias: set the new ones, and a database made under the old names starts again.
- The Desk's data is four tables of its own, `desk_list`, `desk_card`, `desk_check` and `desk_series`: a card has a description (what were notes), and a checklist item is a row of its own and no longer a task with a parent. The sync protocol is version 2, so a device that speaks version 1 is told to update, and the database kept in the browser starts again. The database migrations are squashed into one; a development database made before this is made again (`pnpm seed` makes an account worth looking at).
- A card is opened by `?card=` (it was `?task=`). The Desk is at `/desk` and `/desk/<list>` (it was `/home` and `/lists/<id>`).
- A card can be marked In progress as well as Open and Done, from the Status control in its detail; a small turning mark by its title shows it. Done is never lost to a later In progress from a device that had not heard of it.
- Settings, from the avatar menu: a dialog over the page, and a page of its own at `/account`. Profile (the name), Security (the password, which ends every other session, and the devices signed in, each of which can be signed out), Preferences (the theme) and Data (when this device last synced).
- A list can be any colour, picked from the dot beside its name: a suggestion, or a colour of one's own. A card can be dragged from anywhere on its row, and a click on the row's free space opens it.
- The app has a sidebar at the left of every signed-in page, which is full, a rail of icons, or hidden, from a button in the header and one on the sidebar itself, and is remembered on that device for the Desk and for the other pages. The Desk opens it as a rail. On a phone there is none yet.

### Removed

- The scaffold's notes example, its sign-in and its database code.

### Fixed

- What you search for on the Desk is no longer in the address as a query string, which is sent to the server and any proxy's log (even for a Desk with a key of its own): it is a fragment (`/desk#q=…`), which the browser never sends.
- Opening the Inbox no longer fails on PostgreSQL (a column named twice in one statement was ambiguous there).

[0.5.0]: https://github.com/sovereignfs/tusk/compare/v0.3.0...v0.5.0
[0.4.0]: https://github.com/sovereignfs/tusk/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/sovereignfs/tusk/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/sovereignfs/tusk/compare/v0.1.0...v0.2.1
[0.1.0]: https://github.com/sovereignfs/tusk/releases/tag/v0.1.0
