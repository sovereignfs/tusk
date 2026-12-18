# Epic 20: The suite's sign-in and encryption

## Status

⏳ In progress: 20.1, 20.2 and 20.3 are done.

## Overview

[RFC 0001](../rfcs/0001-the-suites-sign-in-and-encryption.md), built in its rollout's order: Tusk signs in as the suite does, in two modes that never
mix, and what people write is encrypted with keys the server never holds, as in Sovereign and Shopper. The age key and the operator key go. One task
per step of the RFC's rollout, each its own branch.

## Related

[`DESIGN.md`](../../DESIGN.md) §6, §9 · [RFC 0001](../rfcs/0001-the-suites-sign-in-and-encryption.md) · `sovereign`'s `contracts/auth.md`, RFC 0005 and
`docs/encrypting-an-app.md` · Shopper's RFC 0001

## Tasks

#### ✅ 20.1 — The two modes, and the packages

**Goal:** an instance with a core is in suite mode and signs everyone in through it; one without is standalone, with Tusk's own accounts on the
suite's forms; nothing mixes the two.

**Design:** §6; RFC 0001 §1. **Depends on:** 2.5, 2.10.

**Technical:**

- `@sovereignfs/auth` 0.7.0 (`prompt=create`), `@sovereignfs/sdk` 2.12.1 (the ID token's signature checked), `@sovereignfs/ui` 0.111.1, pinned.
- `src/auth/config.ts`: the mode from `TUSK_CORE_*`; `TUSK_AUTH_LOCAL` the contract's boolean, `true` with no core; suite mode wins over it, and the
  settings it ignores are named once at start-up; no way in stops the server.
- `/sign-in` and `/sign-up` in suite mode send the browser to core (`src/auth/suite.ts`), show a failure once, and never loop.
- Linking removed: `SovereignPanel`, `/api/account/unlink-sovereign`, the package's `/sv/link-sovereign` and better-auth's link and unlink.

**Accepts when:** the settings tests hold each mode, the refusal of `1` and `0` and of no way in; an instance with both is in suite mode and has no
password sign-in; `/sign-in` and `/sign-up` redirect to core, `/sign-up` with `prompt=create`; the ID token signed by an unknown key is refused (an
expected failure before); `deploy-check.sh sovereign` checks the redirects.

**Done as:** **Settings** (`src/auth/config.ts`): `readBoolean` takes exactly `true` or `false`, defaulting to `true` unless `TUSK_CORE_URL` is named;
`local` is what was asked and no core; `localIgnored` lists `TUSK_AUTH_LOCAL`, `TUSK_AUTH_SIGNUP` and `TUSK_AUTH_PASSWORD_MIN_LENGTH` when set beside a
core, and `instrumentation-node.ts` warns once with them. `modeOf(settings)` says which. The proxy's copy (`src/config/edge.ts`) follows the same rule,
keeps only `/sign-in` and `/sign-up` in suite mode, and **sends a visitor with no session cookie from them to core with a 307 itself**: the page
has sent its 200 by the time it could, so its own redirect is a browser's, and `curl` or a page with no script would never move. **Pages:** `src/auth/suite.ts` (`toCore`, `suiteStep`: a session goes to its `returnTo`,
an `?error=` is shown, anything else is redirected, `returnTo` through the package's `safeReturnTo`) and `suite-page.tsx` (the failure, with _Try
again_); `SignInForm` is standalone's only, without the Sovereign button. **Linking:** the panel, `src/sovereign/unlink.ts` and its route are gone,
`disabledPaths` turns off `/link-social`, `/unlink-account` and `/sv/link-sovereign`, and Settings, Security shows the password, authenticator app
and passkeys only in standalone mode. `account_not_linked` now says the account was made before the instance signed in through Sovereign. **Tests:**
the mixed-mode tests became tests of an instance moved to suite mode, with an account seeded through better-auth's adapter: refused by its address,
no password route, no link route (`src/auth/sovereign.test.ts`); the browser tests open `/sign-in` and read where it sends them
(`e2e/sovereign.spec.ts`); the `both` instance is now a suite-mode one. `pnpm-workspace.yaml` loses the exclusions of the old releases. **Also fixed:** `/api/account/delete` now removes the session's cookies with its
204; in suite mode a cookie left behind sent the next page to core, which, still signed in, made a new account at once.

**Left out:** the manifest's `encryption` field and `offline_access`, which promise a key return that does not exist until 20.2. Moving an instance
between the modes is not supported (RFC 0001, settled 1); people export first and import after.

#### ✅ 20.2 — The vault and the app key

**Goal:** every account has one app key: released by core in suite mode, kept in Tusk's own vault standalone, with a recovery kit and `LockedState`.

**Design:** RFC 0001 §3.1. **Depends on:** 20.1.

**Technical:** the SDK's `appKeys` and `/keys/return`; `AppVault` on `localVault` standalone; the manifest's `encryption`.

**Accepts when:** a person signs in on a new device and gets their key in both modes; a kit opens it; a locked device shows `LockedState`.

**Done as:** **`src/appkey/`**, as Shopper's `src/keys/` (Tusk's `src/keys/` is the keyboard). Server: `server/vault.ts` (`AppVault` in the auth
store, whose `sv_key_*` tables it already migrated, with `CLIENT_ID` `tusk`; its id is the sign-in value's salt, so one password opens both) and
`server/source.ts` (`keySourceFor`: the vault standalone, core's release in suite mode, by the instance's mode); `app/api/keys/vault` (the SDK's
`vaultRoute`, the account the session's, 404 in suite mode); the package's `keySecrets` plugin for the session's secret. Browser: `keys.tsx`
(`AppKeyProvider`, `useAppKey`: open, locked, unreachable, none; a server that cannot be reached is not a locked key, through `key-fetch.ts`),
`KeyPrompt.tsx` (`LockedState` with the password, or core's Unlock), `KitScreen.tsx` and `/keys/kit` (the kit once, standalone), `KeyReturn.tsx` and
`/keys/return` (core's answer from the fragment). **Sign-in:** the secret the package derives with the sign-in value opens the vault after the server
says yes (`afterSignIn`), at the second step too; the first time it makes the keys and shows the kit; after a reset the kit opens them once, in the
sign-in card. Sign-up makes the keys at once and shows the kit. A password change wraps the keys for the new password before the old goes
(`changePassword`'s key hooks, `prepareChange`, `finishChange`). Sign-out and deleting the account forget the key on the device, and
`People.deletePerson` deletes the vault's records (`deleteAccount`). The manifest has `encryption.return` `/keys/return`. **Tests:** the vault over
real requests, the SDK's `localVault` against better-auth's handler and `vaultRoute` (`src/appkey/vault.test.ts`: the same key on a second device,
nothing for a wrong password or an ended session, a password change, a reset and the kit, one person's session reading only their own record); the
key source per mode; the deletion test seeds vault records and was seen to fail without `deleteAccount`; a browser test (`e2e/appkey.spec.ts`) of a
second sign-in and of a locked session unlocked with the password; the browser helpers keep the kit at a first sign-in.

**Left out:** **nothing is encrypted with the key yet**: the Desk is still on its age key until 20.3, so a person with one may meet both prompts
until then. `offline_access` is not asked for: Shopper's is for a refresh token for its launcher, and key release does not need it. **Core's release is
not tested end to end**: Tusk's fake Sovereign has no key release, so suite mode's way is the SDK's, tested there, and the page's code is Shopper's.
The SDK's fake core releases a key since `@sovereignfs/sdk` 2.13.0 (`release`, `resetKeys`; sovereignfs/sovereign#88), which Tusk 0.7.0 is on;
a browser test through Tusk's fake Sovereign with it is still to be written.
A passkey signs in without the keys (the PRF extension is not wired), and the page then asks for the password. The offline shell has no key source,
since it has no server to ask: it shows no prompt, which is right while nothing needs the key.

#### ✅ 20.3 — The Desk on the app key

**Goal:** every Desk is sealed under the app key, and plain and age-sealed Desks move to it.

**Design:** RFC 0001 §3.2, §7.1, §7.2, and its amendment 1. **Depends on:** 20.2.

**Technical:** list keys wrapped under the app key, the field cipher kept; the move in the browser, resumable; `src/cipher/identity.ts` and age go.

**Accepts when:** a plain and an age-sealed Desk move with nothing lost, offline devices converge, and no plain field reaches the server.

**Done as:** **a Desk key between the app key and the list keys** (RFC 0001 amendment 1): the app key opens only with the server, and the Desk opens
offline. `src/cipher/desk-key.ts` makes it (32 bytes, wrapped under the app key, bound to the account), `list-key.ts` wraps a list key under it (bound
to the list), both in the field cipher's form through `wrap.ts`, so the sync validator's alphabet is unchanged (a list key is 82 characters). The server
keeps it once (`account_settings.desk_key`, migration `0019_add_desk_key`; `keepDeskKey`, a conditional update, `POST /api/encryption/begin` with
`{ deskKey }`, 409 with the one that stands). A device keeps it as a key that cannot be read back (`src/cipher/vault.ts`, version 2 of `tusk-vault`) until
sign-out. `src/screens/KeyContext.tsx` is rewritten over `useAppKey`: with the app key open it makes or opens the Desk key, a plain Desk then moves
through the existing `moveToKey`, and the status is `plain`, `locked`, `old-key` or `unlocked`. **A Desk sealed to an age key** keeps its fields: each
list key is wrapped again under the Desk key (`DeskCipher.rewrap`), the one change of a list's key the sync server takes, and only while the account
still has its age recipient (`ageKeys`); `POST /api/encryption/rewrapped` clears the recipient once `ageKeysRemaining` is 0, and from then the server
refuses a list key in the old form, new or changed, as it does for every account that never had one. The age key comes from what an older version
kept on the device (`loadLegacyIdentity`), or once from the person (`UnlockKey`, rewritten), and is kept in memory only. **Gone:** the offer of a key
(`KeyOffer`), its skip and setup routes and functions, Settings' "turn it on" and "forget the key on this device", and the age wrapping of new lists. A
sealed file opens with the same account's Desk key (`unsealDesk` takes what opens a list key). **Tests:** the keys (`list-key.test.ts`, the vault, the
endpoint and its race), the move off age on a real server (`migrate.test.ts`: two devices, one offline with an edit, a third that never had the age key
reads everything, every list key on the server in the new form; seen to fail without the one rewrap allowed), the existing seal, move, convergence,
sign-out and backup suites on the Desk key, also under `TUSK_TEST_OPERATOR=on`; in the browsers, the chain from the app key to a field with the Desk key
stored and given back by Chromium and WebKit (`e2e/cipher.spec.ts`), and a Desk sealed from the first sign-in, locked on a page without the key and
opened with the password (`e2e/key.spec.ts`).

**Left out:** **age is still read**, for the move alone (`age-list-key.ts`, `age-form.ts`, `identity.ts`, `bech32.ts`, `device.ts`, `age-encryption`,
`UnlockKey`): RFC 0001 §7.2 keeps it for one minor release, and 20.6 removes it. **Under the operator key** a Desk does not move yet and no Desk key is
made; 20.6 does that with the operator key's removal. A person who lost their age key cannot move that Desk, as they could not open it before. The
move off age is not tested in a browser, since making an old Desk needs the database; the unit test does it on all three forms. The `key_offered_at`
column is read by nothing and stays, as a released column does.

#### ✅ 20.4 — Workspace and board keys

**Goal:** a workspace's content is sealed with keys only its people hold.

**Design:** RFC 0001 §3.3, §3.4, §4. **Depends on:** 20.2.

**Technical:** `content_key` and epochs, sealed to members through the SDK's sharing; operations and activity carry ciphertext; notices name no content.

**Accepts when:** the role matrix passes with sealed content; removing someone makes a new epoch; no notice quotes a title.

**Decided with the owner (2026-12-17):** keys reach a person **by mode**, as RFC 0001 §3.4 says: in suite mode through core (`share`, `openShared`), and
standalone by a one-time link. Built in four slices, a commit each: (a) the keys and their records; (b) operations, the board's screen and activity in
ciphertext, and notices without content; (c) giving keys to people added; (d) a new epoch when someone stops reading. Workspaces that exist stay as they are
until 20.6 moves them.

**Slice (a), done as:** `content_key` (a holder's keyring, wrapped in their browser under their app key, one per holder and container, with the latest
epoch it holds) and `key_epoch` on `workspace` and `board` (null for one not sealed), migration `0020_add_content_keys`. `workspace.create` and
`board.create` take the creator's record (`key`, epoch 1; `src/workspaces/keys.ts`, shared), kept in the operation's transaction; `GET /api/keys/content`
gives a person their own records of what they can still reach (`key-records.ts`, the permission in the statement, held role by role). In the browser,
`src/cipher/keyring.ts` (a keyring, its epochs, a holder's record bound to them and the container) and `content.ts` (a field sealed with the SDK's
`encryptBytes`, bound to container, table, row and column, `b1.<epoch>.…`). A person's records go with them (`People.deletePerson`), a container's with it.
Nothing sends a key yet: slice (b) does, with the content.

**Slice (b), part 1, done as:** the server takes sealed content and holds it to its form. A sealed value says what it is for,
`b1.<epoch>.<scope>.<scopeId>.<table>.<row>.<column>.<ciphertext>` (`src/cipher/sealed-form.ts`, pure), and is bound to it, so a value rewritten to say
another row does not open. `sealed-args.ts` names the content arguments of each operation, shared by both sides: the browser seals them (`seal-op.ts`, under
the latest epoch), and the server checks them in the operation's transaction (`content-check.ts`): into a sealed container only a value for that
container, table, row and column (`invalid` otherwise) under its current epoch (`stale` otherwise), and into one that is not, no sealed value. A sealed
board's first list is named in the browser (`backlogId`, `backlogName` on `board.create`), and a sealed name's deletion is confirmed in the browser, which
can read it. In the browser, `src/boards/content-keys.tsx` holds the person's keyrings in memory (read from `GET /api/keys/content` and opened with the app
key) and makes a new container's key; `src/cipher/open-tree.ts` opens any answer where each value is found, checked against the row and column it is in,
and shows "Waiting for its key" for one it cannot. The workspaces, a board, a card's dialog, its comments, the archived cards, the boards' index and the
places to move a card to are all opened this way, and the board's operations sealed. **Nothing new is sealed yet** (`SEAL_NEW` is off until slice (c)
gives keys to the people added); activity, notices, the Inbox and the Planner, and moving or cloning a card to another board, are part 2.

**Slice (b), part 2, done as:** what the server copies of a sealed name (an activity's details, a notice's subject, the Inbox's and the Planner's cards) is
the sealed value itself, which the browser opens. A copy opens wherever it is found, as long as its container's key is held; a row's own field (`{ id,
title }`) only if it is that row's. An activity row with anything sealed carries what it kept (`details`, `personName`), and the browser says it in words
with the same `describe.ts`. **A notice names nothing sealed outside the app:** push, email and core's bell say what happened and not to what ("You were
assigned a card"), which also mends the line for a notice with no subject, once `You were added to the workspace “”`. **Left, and needed before
`SEAL_NEW` is turned on:** a sealed card is not cloned or moved to another board, and nothing is moved into a sealed one (`invalid`), since its title,
description, checklist, comments, labels and history are sealed for its old row and board; the browser has to seal them anew for where they go, with the
destination's labels to match against.

**Slice (c), decided with the owner (2026-12-17):** in suite mode **any holder's browser hands keys on in the background**, to whoever can read a
container and has none; standalone, adding someone gives the adder **a link that works once, for that person, for seven days**. Built in three parts: the
server (c1), the handover through core (c2), the links (c3).

**Slice (c), part 1, done as:** two tables, migration `0021_add_content_grants`: `content_grant` (a keyring sealed to someone through core, by a holder,
until they keep their own record of it) and `content_link` (a keyring wrapped under a link's secret, kept by the hash of its token, for one account, seven
days). Four operations through `POST /api/ops` (`key-ops.ts`), each with its permission in the statement and its row in the role matrix: `key.keep` (your
own record of what you can read, never put back to an older epoch, which uses up what was waiting), `key.grant` and `key.link` (from a holder who can read
it, to someone else who can, under its current epoch), `key.unlink` (by whoever made it, or who administers the container). `GET /api/keys/content` also
gives the keys waiting for you, who is waiting for a key you hold, and the links you made; `GET /api/keys/links/<token>` a link, to the one it was made for.
Waiting keys go with their container and with the person on either end, and expired links with the hourly trim.

**Slice (c), part 2, done as:** in suite mode **every open Tusk hands keys on in the background** (`src/boards/hand-on.ts`, run by `ContentKeysProvider` on
load, every minute and when the page comes back): it keeps what was handed to the person, opened with the SDK's `openShared` against the sharer's keys,
as their own record (`key.keep`), and hands each person waiting for a key it holds a fresh hand-over key with the SDK's `share`, the keyring wrapped under
it (`src/cipher/hand-on.ts`, `key.grant`). The SDK shares one 32-byte key, so a keyring of several epochs travels under the hand-over key, which a link
will carry the same way (part 3). People's keys come from core through two routes asked as the person (`src/workspaces/core-keys.ts`, `people-keys.ts` since part 3):
`GET /api/keys/core/me` and `GET /api/keys/core/people/<accountId>` (renamed in part 3), the second only for someone the caller is handing a key to or has one waiting from.
Calling core as the person needs their refresh token: **Tusk now keeps it**, sealed under `TUSK_ENCRYPTION_KEY` in the auth store (`sv_tokens`, the
`sdkTokenStore` Shopper has), deleted with the account, and suite mode refuses to start without the key. Sign-in asks for `keys` (which core gives an app
with a key return address, so the manifest does not declare it) and `offline_access`. Someone who has not opened Tusk has no keys at core and waits; a
person whose keys changed is neither handed anything nor opened from until the person trusts the change: since 2026-12-18 the pass says who
(`changed`, with their name, which `/api/keys/people/<accountId>` now gives), `ChangedKeys.tsx` asks above the page (Trust the new keys, or Not now
until the next load), and the SDK's `trustChanged` remembers them for the next pass. Tested with real
keys: each person's made as Tusk's vault makes them (the same signed identity core keeps), served by the SDK's fake core, with `handOn` over Tusk's own
routes and operations. **A fix to part 1:** the key operations took only a UUID as an account id, and better-auth's ids are not UUIDs; they take one as the
other operations do.

**Slice (c), part 3, done as:** decided with the owner (2026-12-18, RFC 0001 amendment 2), **standalone hands keys on as suite mode does**, rather than by
the one-time link decided before: Tusk's vault makes each person the same signed identity core keeps, and the SDK's sharing needs only that. The routes
became mode-neutral, `GET /api/keys/me` and `GET /api/keys/people/<accountId>` (`src/workspaces/people-keys.ts`, `src/appkey/server/people.ts`): from
core in suite mode, from the vault standalone, where someone else's answer is their public keys alone. The page has the SDK's sharing in both modes
(`useAppKey().sharing`; standalone, `appKeys` at the page's own address, never asked for a key), and the background pass runs in both. Tested with real
keys and no core. The link's table and operations from part 1 stay, unused, for a link to be offered later to someone who does not trust the server.

**Slice (d), done as:** **a container needs a new epoch exactly when its key is with someone who can no longer read it**: a record, a grant or a link of
an account that is not among its readers (`heldByFormer` in `can.ts`, over `readers`, the one rule of who reads what, which `waitingFor` uses too). Being
removed or leaving, a board made private, an owner made a member: each is caught by what it leaves behind rather than by a list of operations, and so is
any added later. Someone whose account is deleted leaves no record behind, and their app key is deleted with it, so nothing is left to protect.
`GET /api/keys/content` gives a holder of the current epoch who still reads what needs one (`rekey`, `needingNewEpoch`); the background pass makes it
first (`nextEpoch`, `key.rotate`), and then hands it on in the same pass. `key.rotate` moves the container on one epoch only from the one the caller
holds and only while a former holder has its key, conditionally, so two holders at once make it once and the second is handed it; it deletes every
record, grant and link of someone who no longer reads the container, and every grant and link left under the old epoch. Rows keep their epoch, and a
write under an older one is refused as stale until the writer's Tusk is handed the new one. In the role matrix; tested on the statements and, with real
keys, a removal end to end. **Since done (2026-12-18):** taking someone off a board or out of a workspace asks first, saying that what they already saw
or exported stays theirs and nothing added from then on reaches them (`ShareDialog.tsx`, `WorkspaceSettings.tsx`), tested in `e2e/sharing.spec.ts`
on an instance of its own where two people sign up and share a sealed workspace, its keys handed on through Tusk's vault. **Left out:** a
board's writes between the removal and the next pass of a holder are sealed under the old epoch.

**A card carried between boards, done as:** a card moved to or from a sealed board, or copied on one, **keeps its content in the form it had until an
editor's browser seals it anew for where it is**: one operation could not carry it all (a card may have a thousand comments, and an operation is 64 KiB).
The server knows what is not in place from the form alone, which names the board, row and column a value was sealed for (`src/workspaces/carry.ts`:
`inPlace`, `carriedRows`); the card is marked (`card.carried_at`, migration `0022`) while anything is left, and a board's read names its carried cards to
an editor. `GET /api/cards/<id>/carried` gives a page of what is left, and `card.reseal` takes values sealed for this board, row and column at its latest
epoch (plain, to a board that is not sealed), only for values that are not in place, so nothing in place is changed by it, and clears the mark once nothing
is left. In the browser (`src/boards/carry.ts`) each value is opened with the key of where it was sealed and sealed for where it is, a page at a time,
right after the move or the copy and by any editor's browser that opens a board naming a carried card; what it holds no key for is left for one that
does. **Labels** of a move to or from a sealed board are chosen in the browser, by name and colour, and made there first if missing (`labelIds`); the
server matches them as before between two boards it can read. The refusal of slice (b) is gone. **Left as it was written:** a moved card's activity and the
notices naming it, which quote what was said on the board it was on and open for whoever holds that board's key. Nothing is lost by it: a card's
activity has been shown only on boards the reader can see since it was built (`activity-reads.ts`, 2026-11-06), so the entries from the old board go
to its readers, who hold its key, and someone on the new board alone never saw them. Sealing them for the new board would show them what happened
where they could not see. **Accepted:** until a carried card is
sealed anew, readers who hold only the new board's key see "Waiting for its key" for what is left, and an editor sealing it could put other text in a
value that is not in place yet, which the server cannot compare. Tested on the statements, in the role matrix, and with real keys from a move to opened
there.

**Done as a whole; `SEAL_NEW` was off until 20.5:** nothing in 20.4 kept a new workspace or board from being sealed, but a published board, an export
and a backup were still made on the server, which cannot read a sealed one. 20.5 moved them to the browser and turned sealing on.

#### ✅ 20.5 — Publishing, export, import and backup

**Goal:** the features that read content on the server do it in the browser.

**Design:** RFC 0001 §5. **Depends on:** 20.3, 20.4.

**Technical:** `/p/<token>#<key>` drawn in the browser under a nonce; export and import in the browser; backups of ciphertext, restored in the browser.

**Accepts when:** a published board shows to a visitor and its key never reaches the server; a backup restores with the key and not without it.

**In three parts:** publishing; export, import and backup; then sealing new workspaces and boards (`SEAL_NEW`), with a browser test on a sealed board.

**Part 1, publishing, done as:** a sealed board is published with **its keyring wrapped under a fresh 32-byte secret** and **the secret sealed under
the board's key**, both made in the Share dialog (`src/cipher/publication.ts`: `publishSealed`, `openSecret`, `wrapForPublication`,
`openPublication`; the keyring is wrapped as a hand-over is, bound to the board and to `@publication`, which no account can be). `board.publish` takes
`secret` and `keyring` together or not at all: a sealed board needs both, the secret sealed for `publication.secret` of that very board at its current
epoch (`invalid`, `stale`), and a board that is not sealed takes neither; they are kept in two new columns of `publication` (migration `0023`), and
asked again it answers with the secret it has. The address is `/p/<token>#<secret>`; the secret is after `#`, so no browser sends it to the server.
Whoever administers the board makes the address again from what the server keeps (`GET /api/boards/<id>/publication` and `/api/publications` give
the sealed secret, opened with the board's key, in the Share dialog and Settings > Data; "Waiting for its key" where it is not held). **When the
board's key moves on** (slice (d)), the rotate carries the new keyring wrapped under the same secret (`key.rotate`'s `publication`, opened from the
`rekey` entry's sealed secret by the background pass), or it is refused and nothing moves, so the address goes on opening what is written after.
**The page** is `app/p/[token]/page.tsx`: it reads the board as stored (sealed for a sealed board, with its wrapped keyring) and draws it with
`PublishedPage`, which opens it in the browser (`src/published/open.ts`, `openTree` with this board's keyring alone); before that, and for an
address with no secret or the wrong one, its text is "Waiting for its key" and never ciphertext, and it says the address lacks its key. A board that
is not sealed is drawn on the server as before. Tests: the server's checks of `board.publish` and of a published board's rotate, each case seen to
fail with its check removed (row, table, column, epoch, the publication on rotate); with real keys, a sealed board published, read as anyone reads it
(no name, title or secret in it), drawn as "Waiting for its key", opened with the secret and not with none or another, the address made again from
the sealed secret, and still opened after its key moved on, with a card written under the new epoch; the earlier tests of what a published board
shows (no person, markup as text, a colour that is not `#rrggbb` drawn as none) on the new page; in Chromium and WebKit the publishing test, and the
accessibility tests (which include the published page). **Not as task 17.5 had it:** the page is a Next page with a script, by nonce under the app's
policy, where 17.5 had a route handler with no script and a policy of its own, so **an address that is nothing is the not-found page with `noindex`
and a 200**, not a 404: the page streams behind the root loading state (Next's own note on `notFound`), and the proxy, which could answer a 404,
cannot read the database. The answer is the same for every address that is nothing. A rate over the limit is a page saying so, not a 429. **Not
seen yet:** a sealed board published in a browser, which needs `SEAL_NEW` (part 3).

**Part 2, export, import and backup, done as:** **the server's part stays the server's**, so automatic backups need no device, and **what it makes of a
sealed workspace or board is sealed**, with the exporter's own record of its keyring beside it (`keyRecord` on a workspace and a board part, from
`content_key`; none for one that is not sealed). **The browser opens it** (`src/portability/open-file.ts`, `openFile`): the records are opened with the
keyrings the person holds or, failing that, their app key (`ContentKeys.fromRecord`), every sealed value is opened where it is found (`openTree`), and
the records are dropped; if anything does not open, no file is made. Exporting "everything" (Settings > Data), a board (its menu) and a workspace (its
settings) all go through it now, so the board's and the workspace's export is saved by the page rather than followed as a link
(`useContainerExport`), and says when a part cannot be opened on this device yet. **A backup is the server's "everything" with those records**, so it
holds ciphertext and is as private as the database; **restoring is importing it**: Import opens a file's sealed parts with the person's key before
anything reads it, and says so when the key does not open them (another account's backup). The server refuses to import a file with anything sealed in
its workspaces or boards (`sealedIn`), since it would keep ciphertext as text. Tests with real keys: a sealed workspace and board (names, a card, a
checklist item, a comment, a label) exported by the server with no word of it in the file and the records there, opened with the app key alone into a
plain file with no record and no sealed value, which validates and imports; a backup of it with no word of it, refused by the server's check as it
is, restored with the key and not with another key or none; a file with nothing sealed left as it is. Removing the board's record from the export, or
the refusal of a file that did not fully open, failed them. In Chromium and WebKit, the export, import and backup tests, and a board exported from
its menu (the file saved by the browser, with the work and no record), and since 2026-12-18 a whole workspace exported from its settings (two
sealed boards, each card, no sealed value and no record; it fails when the file is saved as the server sent it). **Not yet:** an import of a sealed workspace or board makes plain ones, as
every new workspace and board is plain until part 3; part 3 seals what an import makes as it seals what a person makes.

**Part 3, sealing new workspaces and boards, done as:** **`SEAL_NEW` is on:** a workspace or board made by someone whose app key is open on the device
is sealed, with a fresh keyring and their record of it, and its first list named and sealed in the browser. **An import is sealed as what a person
makes is** (`src/portability/seal-import.ts`): fresh ids for every row, a keyring for each workspace and board with the importer's record, every text
sealed for its new row; only the server's part is sent (`POST /api/import?sealed=1`; no Desk, no comments or activity, which import never wrote), and the
server takes the ids as given and holds every value to its row, epoch 1, or refuses the whole import (`holdTo`, `import.ts`); a part with no record
must hold nothing sealed. A file's workspace and board text may now be sealed text up to what its field's length seals to, and a part may carry a
`keyRecord` (`validate.ts`). **Found in the browser, and fixed:** the browser never named a sealed board's first list, so every sealed board was refused
(the server's check was right: the screen sent no `backlogName`, and `sealOp` sealed a new board's rows for a board the screen named, which a create
has not); a card's dialog opened before the board's keys had arrived kept "Waiting for its key" in its checklist after they came (`useOpened` now
counts a value opened only for the keys it was opened with). **Found in review, and fixed:** the content check found a workspace or board whether the
caller could see it or not, so plain text sent for a sealed board someone cannot see was `invalid` rather than `not_found`, which says that it exists
and is sealed; it now finds only what the caller can see (from task 20.4, slice (b)). Tests: an import sealed with real keys holds none of its words,
validates, is kept under its own ids with the importer's records, and exports back to the words with the key; one with a value sealed for another row,
or sealed values in a part with no record, is refused whole and makes nothing; a new board's first list is sealed for the board it makes (failed without
the fix); someone who cannot see a sealed workspace or board is answered `not_found` for plain text in each kind of row (failed without the fix). In
Chromium and WebKit, the board, workspace, Inbox, notification, filter, keyboard, import and export tests on sealed boards, rewritten where they read
names from the server: the server holds a sealed board's words as ciphertext, its activity names nothing, a card moved to another board has its label
sealed for that board, an import's copy is ciphertext on the server and plain on the screen, a change made "from somewhere else" is another tab of the
same person, and a published sealed board's page from the server holds no word of it, opens in a browser with the key in the address, and says it has
no key without it. **Not yet:** a workspace or board made before is plain until task 20.6 moves it; nothing here is audited (20.8).

#### ✅ 20.6 — Moving workspaces, and removing the operator key

**Goal:** workspaces written plain or under the operator key move to their own keys, and `TUSK_DB_ENCRYPTION` goes.

**Design:** RFC 0001 §6, §7.3, amendment 3. **Depends on:** 20.4.

**Technical:** a member's browser moves a workspace; `src/workspaces/content.ts`'s operator sealing and `src/crypto/operator*.ts` removed. A Desk under
the operator key moves to the Desk key as a plain one does. **Age's reader goes** (20.3 kept it one release): `src/cipher/age-list-key.ts`,
`age-form.ts`, `identity.ts`, `bech32.ts`, `device.ts`, `UnlockKey`, the legacy store of `vault.ts` and `age-encryption`.

**Accepts when:** an instance on the operator key upgrades with nothing lost, and the setting stops the server with what to do.

**Done (2026-12-18), as a removal, not a move** (RFC 0001 amendment 3, decided with the owner, who runs the one instance and will export first):

- **The way across is export and import.** 0.6 exports its own data plain, whichever way it was sealed; this version starts on an empty database and
  imports the file, sealed in the browser. Nothing is moved in place, so the moves of RFC §7.2 and §7.3 are not built.
- **Refused at start-up** (`src/config/index.ts`, `src/db/old-encryption.ts`, `instrumentation-node.ts`): `TUSK_DB_ENCRYPTION` set at all, and a database
  that still holds a value under the operator key (a workspace content column, or a Desk field `{ o }`) or a Desk sealed with an age key
  (`account_settings.recipient`). Each says what to do, names where, never a value, and changes nothing. Sync takes a list key only in the Desk key's
  form (82 characters), so an age file is refused.
- **The operator key is gone:** `src/crypto/operator.ts`, `operator-data.ts`, `src/sync/operator-fields.ts`, the `encrypt-data` tool and its build
  (`scripts/encrypt-data*.{ts,mjs}`, `scripts/build-tools.mjs`, the image's `tools/`), `TUSK_TEST_OPERATOR` and `vitest.setup.ts`, and the `operator`
  option through sync, pull, purge, backup, core's export and the jobs. `src/workspaces/content.ts` keeps only `CONTENT_COLUMNS` and
  `STRUCTURAL_TEXT_COLUMNS`, which `content.test.ts` (was `operator.test.ts`) holds the schema to; every `seal`, `open`, `sealText`, `openText` and
  `inNameOrder` call was unwrapped to what it carried.
- **Age is gone:** the files the technical note lists, `src/cipher/testing.ts` and the CI step that installed `age`, `/api/encryption/rewrapped`, the
  `old-key` state and `unlockOld`, `DeskCipher`'s `legacy`, `hasAgeKeys` and `rewrap`, the encryption state's `recipient`, and the answer's `age`,
  `recipient` and `available`. The device's old `identity` store is still deleted at sign-out, and read by nothing. The `recipient` and
  `key_offered_at` columns stay, read only by the start-up check, since a released column is not dropped by hand.
- **Tests:** `src/db/old-encryption.test.ts` (a clean database starts; a workspace column, a Desk row and an age-sealed Desk each stop it, the message
  says to export and holds no value, nothing is changed; it fails with the age check removed); the config test (any value of the setting stops the
  server); the encryption endpoint's test (an age-form list key is refused; the answer is `{ mode, deskKey }`); the vault's (an older vault opens, and
  its age key is deleted at sign-out); `e2e/cipher.spec.ts` without the age half.
- **Left out:** a workspace made plain before 0.7 and never exported is not moved, and stays readable by the server; the dump-of-the-database test that
  held the operator key to its promise went with it, and 20.8's test that no content is readable on the server takes its place.

#### ➖ 20.7 — Names and addresses sealed at rest (not now)

**Goal:** names and email addresses in the auth store are sealed with the server key.

**Design:** RFC 0001 §2, settled 3. **Depends on:** 20.1, and `@sovereignfs/auth` sealing them (raised in `sovereign`).

**Accepts when:** the auth store holds no plain name or address, and sign-in, reset and adding a person by address still work.

**Not now (2026-12-18)**, decided with the owner (RFC 0001 amendment 4). `sovereign`'s research on data at rest
(`docs/research/0006-data-at-rest.md`, option D) recommends against sealing names and addresses in the accounts' tables: better-auth reads and writes
the address itself on every sign-in path, a name cannot be searched once sealed, and with the key on the same disk it protects only against someone
who has the database alone, whom the database's own protections already cover. It recommends an encrypted disk instead. `@sovereignfs/auth` does not
seal them, and the contracts win over this repository, so Tusk does not ask for it. It is reopened if `sovereign` changes course.

#### ✅ 20.8 — The marker test, and a security review

**Goal:** what the server holds is checked for content on all three databases, and the release is reviewed.

**Design:** RFC 0001 §8; `encrypting-an-app.md`. **Depends on:** 20.3–20.7.

**Accepts when:** the marker test passes on sqld, a file and PostgreSQL, and the review's findings are fixed or written down.

**Done (2026-12-18).** 20.7 is not now (amendment 4): the marker test leaves a person's name and address out, since they are not
content in this release.

- **The marker test** (`src/encryption/marker.test.ts`): a random marker in everything a person writes, as the browser writes it, sealed with real
  keys. A sealed Desk (a list, a card renamed and described, a checklist item) through a device and the server's sync; a sealed workspace and board
  through `applyOp` with every operation that writes content (`sealed-args.ts`: created, renamed, described, a list, a card, a checklist item, a
  comment edited, a label changed), the card labelled and moved, a second person added and assigned (activity and notices), and the board published.
  Then **every row of every table**, in the app's store and the auth store (one schema on PostgreSQL, searched once), is searched for the marker as
  text, as hex and as base64 and base64url at each alignment: none is found, and nor is the published address's secret. A second case writes a
  marker into a workspace with no key and finds it, and finds the marker inside hex and base64 at each alignment, so that finding none means
  something. Tusk stores no files, so the database is all there is. **It passes on the file, sqld and PostgreSQL.**
- **The review** read what epic 20 adds to the server: the routes (`/api/keys/vault`, `/content`, `/me`, `/people/<accountId>`, `/links/<token>`,
  `/api/cards/<id>/carried`, `/keys/return`, `/p/<token>`), the key operations, the content check and what the server logs. Each route finds the
  session first and decides in its statement; a refusal reads as not found; another person's keys go only to someone handing them a key or being
  handed one, and only their public keys; the key release's return path is the SDK's, kept on the device and held to a path of this site; nothing the
  server logs carries content. **No new defect.** What it found that stays, written down rather than fixed:
  - **A stolen session reads its own wrapped keys from the vault**, and can guess the password against them away from the server: the SDK's vault, as
    in Shopper and core. The session cookie's protections are what hold it.
  - **Standalone trusts Tusk's server for people's public keys** (amendment 2). The SDK keeps the first key it sees for a person and refuses a later
    change, so a swap is caught once someone has been seen; when a person's keys change (a new account key at core), nothing is shared with them until
    the person is asked and trusts the new keys (since 2026-12-18).
  - **An editor sealing a carried card anew could put other text in it** (20.4): the server cannot compare what it cannot read.
  - **Someone removed keeps what they already read**, and until a reader still on the board has Tusk open, writes go under the old key (20.4 slice (d));
    the removal dialog says the first (since 2026-12-18).
  - **A published address is the key:** whoever has the link reads the board, and a browser's history keeps it. Unpublishing takes the address away.
  - **Names and addresses** are in the auth store as written (20.7, not now: amendment 4).
- **The image and a fresh instance** (2026-12-18): `pnpm boot-check` boots a fresh built instance healthy on a file, sqld and PostgreSQL, and
  `scripts/deploy-check.sh` brings the image up in every setup of `deploy/` from nothing (sqld, file, PostgreSQL, `docker run`, hosted by Sovereign, and
  a wrong setting refused): all ok. **CI's boot step was broken by 20.1:** an instance with no core is standalone, whose accounts need `TUSK_URL` and
  `TUSK_AUTH_SECRET`, and the step set neither (before 20.1 local sign-in was off unless asked for, so it needed none). `ci.yml` gives the step both.
