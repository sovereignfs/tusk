# RFC 0001 — The suite's sign-in, and encryption the server cannot read

|               |                                                                                                                                                                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status**    | Draft; its open questions settled with the owner on 2026-12-17                                                                                                                                                                                                                                    |
| **Date**      | December 2026                                                                                                                                                                                                                                                                                     |
| **Author**    | Claude Code, at the owner's request                                                                                                                                                                                                                                                               |
| **Scope**     | `DESIGN.md` §6, §9, §13 to §16, §20, §21, §22, §23.3, §25.2; `src/auth/`, `src/cipher/`, `src/encryption/`, `src/crypto/`, `src/local/`, `src/workspaces/`, `src/boards/`, `src/published/`, `src/backup/`, `src/notifications/`, `src/portability/`; `sovereign.manifest.json`                   |
| **Builds on** | `sovereign`'s [RFC 0005](https://github.com/sovereignfs/sovereign/blob/main/docs/rfcs/0005-end-to-end-encryption.md) and [RFC 0007](https://github.com/sovereignfs/sovereign/blob/main/docs/rfcs/0007-one-sign-in.md), its `docs/encrypting-an-app.md`, `docs/specs/auth.md` and sdk §9.3 to §9.5 |
| **Model**     | `sovereignfs/shopper`'s RFC 0001 (encryption the server cannot read) and its ADR 0001 (sign-in on `@sovereignfs/auth`), built and released                                                                                                                                                        |

> **Not yet audited.** The suite's design and code that this RFC adopts have not been reviewed by a cryptographer or audited. Every place Tusk
> describes the feature says so, as `docs/encrypting-an-app.md` in `sovereign` requires.

## Summary

Tusk signs people in, and keeps what they write, the way the suite now does, so that a person meets one model in every app:

1. **Two modes, never mixed.** In **suite mode** (a Sovereign core is configured) everyone signs in through core, and Tusk's `/sign-in` and
   `/sign-up` show nothing of their own: they send the browser to core. In **standalone mode** (no core) everyone signs in with Tusk's own
   accounts, on the design system's forms, exactly as Shopper and core do. The "local and core on one instance" mode, and linking the two, go.
2. **Encryption is always on, for every account, the Desk and the workspaces alike.** What people write is encrypted in the browser before it is
   sent. Each account has one **app key**: released by core in suite mode (`appKeys`), kept in Tusk's own vault in standalone mode (`AppVault`,
   `localVault`), unlocked at sign-in and backed by a recovery kit. Every container of content has a key of its own, held only by the people who
   can read it: a **Desk list key** for each list of a Desk, a **workspace key** and a **board key** for each workspace and board.
3. **The age personal key goes**, and so does the opt-in. **The operator key goes for content**: `TUSK_ENCRYPTION_KEY` seals only what the server
   must hold itself (credentials and push devices). The default of plain text on the server goes with both.

**Only sign-in and encryption change.** Every other feature of Tusk keeps its behaviour, colours included. Where encryption forces a change
(publishing, backups, the words of a notice that leaves the app), it is the smallest that keeps the feature working.

What is promised is RFC 0005's and no more: **what people write is safe from someone who reads the server**, its database, its disk or its
backups. It is not promised against whoever runs the server, which sends the app's code.

## Motivation

- **Sign-in.** `develop` already moved Tusk onto `@sovereignfs/auth` (0.6.0): the password never reaches the server, the forms are the design
  system's, and core is a way in through the package's `./core`. What is left is the shape of the deployment. Shopper settled it as two modes;
  Tusk still offers both ways on one instance, with a page that is Tusk's own even when core is the only way in, and a linking flow that only that
  mixed mode needs. A person who opens Tusk from their Sovereign instance should simply be signed in by their Sovereign, as in every other app.
- **Encryption.** Tusk today has three states that exclude each other (`DESIGN.md` §9): plain text by default; an **opt-in age key for the Desk
  only**, which the person must download and keep as a file, with nothing that recovers it; and an **operator key** that seals everything with a
  key the server holds. Workspaces are always readable by the server. Since §9 was written, the suite has an answer that needs none of that:
  RFC 0005 is built and published in `@sovereignfs/sdk`, Shopper keeps every list and household encrypted with it, and Tally and Wallet encrypt
  everything people write. Tusk is now the app of the suite whose server reads the most, and the one that asks a person to handle a key file.
- **The Desk is most of the way there.** A sealed Desk already has a key for each list, fields encrypted with AES-GCM bound to their row and field,
  reminders that name no card, and a worker that opens a reminder on the device. Only the key that wraps the list keys is age's. Replacing it with
  the app key keeps every byte of field ciphertext as it is.

## Current state

| What                   | Today (`develop`, 0.6.0)                                                                                                                                                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in                | `@sovereignfs/auth` 0.6.0; the derived sign-in value; `./core` on the SDK's steps, checked hourly; sign-out through core; `TUSK_AUTH_LOCAL` (`1` or `true`, off by default) and core can both be on; linking in Settings, Security  |
| Key store at sign-in   | None: the flows are given no key store's hooks, so a password unlocks nothing, and there is no recovery kit                                                                                                                         |
| Manifest               | Manifest 5, no `encryption`, scopes `openid profile email`                                                                                                                                                                          |
| The Desk               | Plain on the server by default. Opt-in: an age identity made or uploaded in the browser (`src/cipher/identity.ts`), list keys wrapped to its recipient (`list-key.ts`), fields AES-GCM (`field.ts`); kept per device until sign-out |
| Workspaces             | Plain on the server, or sealed by the server under `TUSK_DB_ENCRYPTION=on` (`src/workspaces/content.ts`, `src/crypto/operator*.ts`), which then reads them to work                                                                  |
| Where the server reads | Activity sentences (`describe.ts`), notices and their push, mail and core-bell text (`notifications/deliver.ts`), published boards (`src/published/render.ts`), backups to git, the workspace export and import, sorting by name    |
| Packages               | `@sovereignfs/auth` 0.6.0, `sdk` 2.11.0, `ui` 0.105.0, `age-encryption` 0.3.1. Shopper is on `auth` 0.7.0, `sdk` 2.12.1, `ui` 0.107.4                                                                                               |

## Design

### 1. Two modes of signing in

The mode is decided by the instance's settings, once, at start-up, never per request and never by the viewport:

| Mode                                   | Who signs in, and how                                                                                                                                     |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Suite mode** (`TUSK_CORE_*` are set) | Everyone, through core: the package's `./core` on the SDK's steps, matched by `sub`, never by email. Core's passkeys, second step and recovery are core's |
| **Standalone mode** (no core)          | Everyone, with Tusk's own accounts (`TUSK_AUTH_LOCAL=true`): a password, passkeys and an authenticator app with backup codes, on the package's preset     |

- **In suite mode `/sign-in` and `/sign-up` render nothing of their own.** Someone with a session goes where they were going; anyone else is sent
  at once to `/api/auth/sign-in/sovereign?returnTo=…`, and `/sign-up` asks core for `prompt=create`, which opens core's sign-up (`@sovereignfs/auth`
  0.7.0, core 0.140.0 and later). A return from core with `?error=` is shown once, with a way to try again, and never sent back to core by itself,
  so a failure there cannot loop. This is Shopper's `suiteStep`, taken as it is.
- **In standalone mode the pages are the design system's forms** on the package's flows, as today, with the key store's hooks (§3.2) and the
  recovery kit after sign-up. They look and behave as core's and Shopper's do: one sign-in for the suite, whether or not a core is there.
- **An instance configured with both starts in suite mode** and logs, once at start-up, that its own accounts cannot sign in while it is. An
  account that was linked to core before keeps working, since it is found by its `sub`. **Linking** (`LinkSovereignPanel`,
  `/api/account/unlink-sovereign`) and the rules that only the mixed mode needed are removed. **Moving an instance from standalone to suite mode
  is not supported** (settled, 1): its own accounts export before the switch, from Settings, Data, and import after signing in through core.
- **`TUSK_AUTH_LOCAL` is the contract's boolean** (`contracts/env.md`): exactly `true` or `false`, `true` by default when there is no core and
  `false` when there is. The `1` Tusk accepts today is refused at start-up, naming the variable, as the package does.
- **The manifest gains** `"encryption": { "return": "/keys/return" }` and the scope `offline_access`, so that core releases Tusk's key and the
  SDK can ask core for other people's public keys (§3.4) with nobody present.
- **The packages move to** `@sovereignfs/auth` 0.7.0 or later, `@sovereignfs/sdk` 2.12 or later and `@sovereignfs/ui` 0.107 or later, each exact,
  better-auth at the version the package names.

Everything of `develop`'s sign-in that is not about the mixed mode stays: the derived sign-in value, the move of passwords stored before 0.6.0,
the hourly check against core, signing out through core, the notices, and the user id as the owner of everything.

### 2. What is encrypted, and what is not

Encrypted **in the browser**, always, for every account:

| Container   | Its key       | Encrypted fields                                                                                                                                              |
| ----------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Desk list | Its list key  | As a sealed Desk today (§9.2): list names and colours, titles, descriptions, checklist items, rules, dates, stars, start and completion times, sort settings  |
| A workspace | Workspace key | Its name                                                                                                                                                      |
| A board     | Board key     | Its name and description; its lists' names; its cards' titles and descriptions; its labels' names; checklist items; comments; the names an activity row keeps |

**Readable by the server**, as the structure it needs to sync, order, check permissions, remind and count:

- ids and every `*_id`, roles, kinds, positions, colours of boards and labels, visibility, and the times of creation, archiving and deletion;
- **a board card's due date, time and end**, which the Planner, the Inbox's order, the daily brief and reminders query (§6). The Desk's dates stay
  encrypted, as on a sealed Desk today, and reminders for them stay times only (§25.2);
- who is in which workspace and on which board, who is assigned to which card, who wrote which comment and when, how many of anything there are,
  and the size and timing of changes;
- a person's name and email address, to the server that runs, since sign-in, mail and adding someone by email need them; not sealed at rest
  (amendment 4).

A colour a person picks for a board or a label stays readable: it is drawn by the server-rendered shell before any key is open, and it says
little. They stay as they are (settled, 4): this RFC changes nothing of colours.

**Sealed by the server** under `TUSK_ENCRYPTION_KEY`: a git host's credential (§21.2) and a push device's keys, as today, and **a person's name
and email address** (settled, 3), as Shopper seals its people's. Nothing of what people write. The name and address are in the auth store, which
is `@sovereignfs/auth`'s tables, so Tusk does not seal them by hand: it raises in `sovereign` a way for the package to seal them with a key the app
gives it, with a keyed hash of the normalised address beside it so that sign-in, a reset and adding someone by email still find an account by an
equal address. Tusk seals them once the package can (§What it depends on).

### 3. Keys

#### 3.1 The account's app key

The key source is decided **per account, by how it signs in**, which in two exclusive modes is the same as per instance:

- **Suite mode:** `appKeys({ core, clientId, returnTo: '/keys/return', secretPath: '/api/auth/sv/key-secret' })` (sdk §9.3). `open()` gives the
  app key or `{ state: 'locked' }`; locked, a page shows `LockedState` with `unlock()`, which goes to core's `/keys/release` and back to
  `/keys/return`, where `receive()` reads the answer. Core's passkeys that unlock, its recovery kit and its escrow work for Tusk as for every
  encrypted app.
- **Standalone mode:** `new AppVault(database)` on the auth store, whose tables `develop` already migrates, and `vaultRoute` at `/auth/vault`. In the
  page, `localVault({ clientId: 'TUSK', vaultId })`: `derive(password, address)` gives the sign-in value already sent today and a secret that
  `afterSignIn` uses to set the keys up or open them. The kit is shown once after sign-up (`kitPending`, `keepKit`, `RecoveryKit` from
  `@sovereignfs/ui`); `unlockWithKit` opens the vault after a forgotten password; `prepareChange` and `finishChange` change a password.
- **A passkey or a reset in standalone mode** signs in without the password, and Tusk's vault has no passkey that unlocks (that needs core). The
  key then stays locked, and `LockedState` asks for the password, or the kit after a reset. Settings, Security says so beside the passkeys.
- **On a device**, the key is kept as sdk §9.3 keeps it: wrapped by a device key and by the session's key secret, so that a session that ends,
  with or without a page open, leaves nothing that opens. Signing out calls `forget()` and deletes the device's store, as §8.5 does today.

`src/keys/` is one interface over both, `open()`, `unlock()`, `forget()`, used by everything that encrypts, as Shopper's is.

#### 3.2 Desk list keys

- **Unchanged:** 32 random bytes for each list, fields AES-GCM bound to table, row and field (`src/cipher/field.ts`), the wrapped key kept in the
  list's own field `key` so that it syncs, is purged and comes back with the list.
- **Changed:** the list key is wrapped **under the person's Desk key** (amendment 1), itself wrapped under the app key, with WebCrypto's AES-GCM and the
  list's id as associated data, in place of age. When the SDK publishes a call that wraps a document key under one's own app key (raised by Shopper in `sovereign`), Tusk moves onto it.
- The service worker's wake is unchanged: on a device whose person chose it, it is given list keys and never the app key (§25.2).

#### 3.3 Workspace and board keys

- **A workspace has a key**, `newDocumentKey()` with the workspace id as `documentId`, made in the browser of the person who creates it. It
  encrypts the workspace's name and nothing else.
- **A board has a key** of its own, made by its creator's browser. It encrypts everything of the board (§2).
- **Who holds which** follows who may read (`DESIGN.md` §7.2), and nothing else does:

  | Key               | Held by                                               |
  | ----------------- | ----------------------------------------------------- |
  | A workspace's     | Every member of the workspace                         |
  | A public board's  | Every member of its workspace, since each may view it |
  | A private board's | Its members and the workspace's owners                |

- **Each holder keeps a record:** the key wrapped under their own app key (as §3.2), in one new table, `content_key` (`scope` `workspace` or
  `board`, `scope_id`, `epoch`, `account_id`, `record`), on both dialects. A record wraps the holder's **keyring**, every epoch of that key they
  were given, so that someone added later reads what was written before them, as Shopper's household records do.
- **Giving a key to someone else** is `share({ documentKey, documentId, to, identity })` after `checkPerson` has checked their keys (§3.4); the
  receiver's device opens it with `openShared` and stores it again as a record of its own. Until then the share waits in `content_key_pending`.
- **A key epoch.** Removing someone, someone leaving, or a board made private makes a new key at the next write by a remaining holder's device,
  given only to those who still read. (Built in task 20.4 slice (d) a little differently: at the next background pass of a remaining holder's Tusk,
  whenever a key is with someone who can no longer read it, whatever made them stop.) Rows keep the epoch they were written under; the server refuses a write under an epoch the key has moved past.
  What the removed person already read stays theirs, and the dialog that removes says so.
- **The server never sees a workspace or board key.** It stores records it cannot open.

#### 3.4 Other people's keys

Giving a key to someone needs their public keys for Tusk, which they have only once they have opened Tusk.

- **In suite mode** core serves them (`keys.person`, sdk §9.4). Adding a person to a workspace or a board makes their membership at once, as now,
  and their keys are given by the first device of a holder that is online and can check them. Until then the person sees the workspace or board as
  "Waiting for someone to open Tusk", never ciphertext.
- **Changed by amendment 2: standalone hands keys on as suite mode does, from Tusk's vault, and there is no link.** As first written: **in standalone mode the SDK cannot yet do this.** sdk §9.5: "an app with no core shares nothing yet". Shopper raised the call that lifts it in
  `sovereign`. Until it is published, **a key is handed over by a link**: adding a person in standalone mode gives the owner a one-time link,
  `/k/<token>#<secret>`, whose secret wraps the keys the person needs and never reaches the server (Shopper's invitation link, the same
  primitives). The person opens it signed in, their browser takes the keys and keeps them as records of their own, and the wrapped copy is deleted.
  A link that leaks before it is used gives those keys to whoever uses it first, which the dialog says; revoking it deletes the wrapped keys.
- **A new epoch in standalone mode** cannot reach the remaining holders without that SDK call either. Until it lands, removing someone marks the
  key as needing a new epoch and keeps the current one, and the dialog says plainly that the removed person could still read what is added if they
  also had a copy of the database. Nothing is hidden from the person removing.

### 4. On the server

- **An operation carries ciphertext** where it carried text (`POST /api/ops`, §7.3), with the epoch it was written under. The server's validators
  check sizes and structure; the content rules run in the browser, shared as today. The permission is still in the statement (§7.1).
- **Activity** is still written by the server in the operation's transaction. **The names it keeps are sent by the browser, encrypted under the
  board key**, as part of the operation (`activity: { title, from, to, name }`, whichever the kind needs), and stored as `details` ciphertext beside
  the readable kind. `describe.ts` moves to the browser. A member could send names that are not the card's; a member can already write what they
  like on the board, so this is within what membership gives.
- **Notices** in Tusk's own bell carry the board-key ciphertext of their subject and are worded on the device ("Ana assigned you Fix login").
  **Anything that leaves the app** (Web Push, mail, core's bell) **names no content**: "Ana assigned you a card", "You have 3 cards due today",
  RFC 0005 §8's rule. A board card's reminder is "A card is due", since its title is the board's and no worker holds board keys.
- **Moving a card to another board** re-encrypts its fields, checklist, comments and kept activity names under the target board's key in the
  mover's browser, in the same `card.moveToBoard` operation. Cloning does the same for what it copies.
- **Sorting by a name** (`content.ts` sorts opened names today) moves to the browser; the server orders by position and time only.
- **Nothing on the server opens content.** `src/workspaces/content.ts` stops being a sealing boundary: its registry of content and structural
  columns stays, held by its test to the schema, now as the list of what the browser encrypts.
- **Logs** keep ids and kinds of failure, as now; the server has nothing else to log.

### 5. What moves to the browser, or changes

| Feature                     | Under this RFC                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Search, a board's filter    | Unchanged: already in the browser                                                                                                                                                                                                                                                                                                                                             |
| The Planner, the Inbox      | The server serves the cards by structure and dates; the page opens titles with the board keys it holds                                                                                                                                                                                                                                                                        |
| **Publishing** (§14.6)      | **The key travels in the address**: `/p/<token>#<key>`. Publishing gives the board's current keyring to a publication record wrapped under a secret in the fragment; the page is the shell's, renders the board in the browser and keeps its strict policy. A new epoch is given to the publication by the device that makes it. Unpublishing deletes the record (settled, 2) |
| **Export and import** (§20) | Made and read **in the browser**, as a sealed Desk's are today: a plain JSON file in the person's hands. Core's export of a person keeps Tusk's part as stored, ciphertext and records, marked end to end                                                                                                                                                                     |
| **Backup to git** (§21)     | Still made on the server, so automatic backups need no device, and so **ciphertext with the person's key records**, as private as the database. Restoring is an import in the browser, which opens it with the person's app key (their password, the kit, or core). Settings says so plainly                                                                                  |
| Daily brief, reminders      | Board cards: from their readable dates, worded without content (§4). The Desk: times only, as a sealed Desk today                                                                                                                                                                                                                                                             |
| Deleting a person (§22)     | Also deletes their `content_key` records, their pending shares, and `vault.deleteAccount` in standalone mode, in `People.deletePerson`'s transaction                                                                                                                                                                                                                          |

### 6. Removing the age key and the operator key

- **Gone:** `age-encryption`, `src/cipher/identity.ts`, `bech32.ts`, the age half of `list-key.ts`, `src/encryption/` (the `none`, `moving`,
  `personal` state and the once-only skip), the key screens `KeyOffer` and `UnlockKey` (`LockedState` replaces them), the opt-in after sign-up,
  Settings, Data's "turn it on", and the sealed-Desk path of `src/portability/unseal.ts`. The browser test against the real `age` goes with them.
- **Gone:** `TUSK_DB_ENCRYPTION`, `src/crypto/operator.ts`, `operator-data.ts`, `pnpm encrypt-data` and `tools/encrypt-data.mjs`, the start-up
  refusal of mixed modes, and `TUSK_TEST_OPERATOR`. `TUSK_ENCRYPTION_KEY` and its rotation stay, for §2's two things. `.env.example`, the
  `Dockerfile` (the tool it ships) and `deploy/` change in the same change.
- **Words.** No screen calls it "end-to-end" or "zero-knowledge": Settings, Encryption says "Only you can read your Desk. Only the people on a
  board can read it. Not yet audited.", with the kit (standalone) or a link to core's Security page (suite).

### 7. Moving what is there

Every move is driven by a browser that holds the app key, in resumable batches, and never silently by the server.

1. **A plain Desk** (the default until now): on its owner's first unlock, the browser makes list keys and encrypts the Desk through the sync
   path, with `moveToKey` (`src/local/migrate.ts`), which already does this for a Desk turned on later. Once done, the server refuses plain Desk
   fields for that account, as for a sealed Desk today.
2. **A Desk sealed with an age key:** the field ciphertext stays. On the first unlock after the upgrade, the person gives their age key **once**,
   by file or by pasting, and the browser re-wraps each list key under the app key. The reader of age is kept for this alone, for one minor
   release, and deleted in the next, whose `CHANGELOG.md` says before upgrading that every such Desk must have been opened once. A person who has
   lost the age key has lost that Desk already, as §9.1 said.
3. **A plain or operator-sealed workspace:** on the first unlock of one of its owners, their browser makes the workspace and board keys, pulls
   the content (which the server opens with `TUSK_ENCRYPTION_KEY` one last time, for that workspace's members only), encrypts it, and writes it in
   one workspace-level operation per board, only if the board's `version` is what the browser last read. **It moves only when every holder can be
   given the keys**: in suite mode, once each has opened Tusk; in standalone mode, a workspace of one person, or one whose people have each taken a
   key link (§3.4). Until then it stays as it is, and Settings says, for each workspace, which it is.
4. **The protocol versions** of `/api/sync` and `/api/ops` go up, so that a page cached from before is told to update before it can send plain text.

## What it protects, and what it does not

As `docs/encrypting-an-app.md` sets out, and `docs/encryption.md` will say in Tusk's words:

- **It protects against someone who reads the server:** a copy of the database, a backup, a backup in a git repository or a disk holds ciphertext,
  wrapped keys and public keys.
- **It does not protect against whoever runs the server,** which sends the app's code and could send changed code. No document says the operator
  "cannot" read anything.
- **The server still sees** §2's structure: who works with whom, how many cards there are on which board, when they change, and the due dates of
  board cards.
- **In standalone mode, a forgotten password and a lost kit together lose the Desk for good,** and a workspace too unless another member still
  has its key. In suite mode, core says what it says about its kit and escrow.
- **The people a board is shared with** read all of it, and keep what they read.

## Alternatives considered

| Alternative                                                 | Why not                                                                                                                                                                                                            |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Keep local and core on one instance                         | Two key sources in one workspace, and sharing between them waits on the SDK call standalone mode lacks; a page of Tusk's own where core should simply sign people in. Shopper chose two modes for the same reasons |
| Keep the age key, made mandatory                            | A key file a person must keep, with nothing that recovers it, and a model no other app of the suite uses                                                                                                           |
| Encrypt the Desk only, leave workspaces readable (§9 today) | Shared work is where most of what a team writes is. Shopper's households show the server needs none of it                                                                                                          |
| One key per workspace for all its boards                    | A private board would be readable by every member of the workspace who also had the database                                                                                                                       |
| Keep the operator key beside the app key                    | Two code paths for every read and write, for a mode the app key makes redundant                                                                                                                                    |
| Publishing as a plain copy the server renders               | The server would read a published board, and the copy would be the board as it was, not as it is                                                                                                                   |
| Backups made in the browser, readable                       | Automatic backups would need a device open at the time. A person who wants a readable copy exports it                                                                                                              |
| Drop publishing                                             | A loss of a feature people use; the fragment does what is needed                                                                                                                                                   |

## Settled with the owner (2026-12-17)

1. **Moving an instance from standalone to suite mode: not now.** No move page and no transition mode. An instance configured with both starts
   in suite mode and logs, at start-up, how many of its own accounts can no longer sign in. People export before the switch and import after
   signing in through core; `docs/` says so where the mode is described.
2. **Publishing: the key in the link.** `/p/<token>#<key>`, the board drawn in the visitor's browser, always the board as it is now. The page
   gains a script, allowed by a nonce and nothing else; it still fetches nothing from another site, and `noindex`, `no-referrer` and the rate per
   address stay. `?card=` stays a way to open one card.
3. **Names and addresses: sealed at rest** under `TUSK_ENCRYPTION_KEY`, through `@sovereignfs/auth` once it can (§2). Until it can, they stay as
   the package keeps them. _Withdrawn by amendment 4: not now._
4. **Colours: unchanged.** A board's and a label's colour stay readable, and nothing else of colours changes.
5. **Board cards' due dates stay readable,** so that the Planner, the daily brief and reminders keep working with no device open, worded
   without content (§4).

## What it depends on

- In `sovereign`, published: `@sovereignfs/auth` 0.7.0 (`prompt=create`), sdk §9.3 to §9.5. Nothing else is needed for suite mode.
- In `sovereign`, raised by Shopper and not yet published: **sharing with no core** (§3.4, standalone sharing and epochs), **a document key by
  link** (§3.4's link; Tusk builds it on the SDK's primitives until then) and **wrapping a document key under one's own app key** (§3.2; WebCrypto
  until then). Tusk adds its need to each.
- ~~In `sovereign`, raised by Tusk: sealing a person's name and address at rest in `@sovereignfs/auth`'s tables.~~ Not asked for (amendment 4).
- In `sovereign`, raised by Tusk (2026-12-18): **the SDK's fake core releasing an app key** (`createFakeCore` answering `/keys/release` as core
  does). The answer is sealed with `@sovereignfs/crypto`'s `sealRelease`, which is private and not exported by the SDK, so an app cannot test suite
  mode's key release in a browser without copying it. Until then that path is tested by the SDK's and core's own tests.

## Rollout

In this order, as the tasks of epic 20 ([`docs/epics/suite.md`](../epics/suite.md)):

1. The two modes and the packages (§1). Done in 20.1.
2. The vault and the app key, the kit, and `LockedState` (§3.1). Done in 20.2.
3. The Desk on the app key, and moving plain and age-sealed Desks (§3.2, §7.1, §7.2). Done in 20.3, with amendment 1.
4. Workspace and board keys, operations and activity in ciphertext, notices without content (§3.3, §3.4, §4).
5. Publishing, export, import and backup (§5).
6. Moving workspaces, and removing the operator key (§6, §7.3).
7. ~~Names and addresses sealed at rest~~: not now (amendment 4).
8. The marker test of `encrypting-an-app.md` on all three databases, and a security review of the release.

`DESIGN.md` §6 and §9 are rewritten as each lands; until then this RFC says what the rows build.

## Decision requested

Accept the two modes (§1), encryption always on for the Desk and workspaces (§2, §3), and the removal of the age and operator keys (§6), as
settled above.

## Amendment 1: the Desk key (task 20.3, 2026-12-17)

**§3.2 said a list key is wrapped under the app key. It is wrapped under a Desk key, which is wrapped under the app key.** The app key opens only with
the server's help: `open()` needs the session's key secret (sdk §9.3), so a device that is offline has no app key. The Desk is offline-first (`DESIGN.md`
§8), and a list key wrapped under the app key could be neither opened nor made offline: a device that started with no network would show nothing of its
Desk, and a list made offline could not be given a key.

- **The Desk key** is 32 random bytes per account, made by the first device that opens the app key. The server keeps it wrapped under the app key, bound
  to the account (`account_settings.desk_key`), set once by a conditional update so that two devices that make one at once end with the first's.
- **A device keeps it** as a WebCrypto key that cannot be read back, in IndexedDB, per account, until sign-out (`src/cipher/vault.ts`). Chromium and
  WebKit both store such an AES key and give it back (`e2e/cipher.spec.ts`), which they did not for the age key's X25519 form.
- **What it gives up:** a session that ends while a device is offline, or is ended from another device, leaves that device able to read its Desk until it
  next reaches the server and signs out, where the app key alone would leave it nothing. That is what a device that kept the age key could do before, and
  less than Shopper's devices keep (its working copy holds opened text). Signing out, and an ended session found at the next sync, delete it.
- **A new device needs nothing more:** the app key the person's password, kit or Sovereign opens brings the Desk key with it.
- **Rejected:** wrapping list keys under the app key directly (no offline Desk); keeping the app key itself on the device past its session (the SDK
  binds it to the session on purpose, and every encrypted app of the suite would then differ in what a session's end means).

## Amendment 2: standalone hands keys on as suite mode does (task 20.4, 2026-12-18)

**§3.4 said that in standalone mode a key is handed over by a one-time link, because the SDK shares nothing with no core. Standalone hands keys on
exactly as suite mode does, through Tusk's own server, and nobody sends a link.** Decided with the owner.

- **What made it possible:** Tusk's vault (§3.1) makes each person the same signed identity core keeps for an app: a receiving and a signing key pair,
  the private halves wrapped under their app key, the public halves signed with their account's signing key (the SDK's `localVault`, at first sign-in).
  The SDK's `checkPerson`, `share` and `openShared` need only those keys, not core. So Tusk's server gives them from its vault
  (`GET /api/keys/me`, `GET /api/keys/people/<accountId>`) where suite mode asks core, and the same background hand-over runs in both modes: someone
  added is let in as soon as anyone who holds the key has Tusk open.
- **What it trusts:** in suite mode a person's keys are whatever core says they are; standalone, whatever Tusk's server says. A server that swapped a
  person's keys for its own could be handed the next key given to them. `checkPerson` remembers each person's account signing key on first use and
  refuses a change, which catches a swap after someone has been seen; a link, whose secret never reaches the server, would not have to trust it at
  all. The owner chose the hand-over; the link's tables and operations (`content_link`, `key.link`, `key.unlink`) are built but not used, for a link
  to be offered later as a choice for someone who does not trust the server.
- **A new epoch in standalone mode** (slice (d)) is handed on the same way, so the gap §3.4 described for it goes too.
- **What it depends on:** nothing in `sovereign` any longer for standalone sharing; the call Shopper raised is not needed by Tusk.

## Amendment 3: export and import, not a move in place (task 20.6, 2026-12-18)

**§7.2 and §7.3 moved data sealed the old ways onto people's keys in place: a Desk sealed with an age key, by a device that has it, and workspaces under
the operator key or in the clear, by a member's browser. Neither is built. An instance with such data moves it by export and import, and this version
removes the age key and the operator key outright.** Decided with the owner, who runs the one instance there is and will export before upgrading.

- **The way across:** the version before (0.6) opens its own data, whichever way it is sealed, and exports it as a plain file (Settings, Data, Export).
  This version starts on an empty database, and the file is imported: the Desk under the person's Desk key, and each workspace and board under keys of
  its own (§20.2's import). Nothing is moved on the server, and the server never reads what it carries.
- **What an import does not carry** (as before): comments and activity stay in the file, not on the boards; publications and a backup connection are
  made again; an archived board comes back open.
- **What this version refuses:** `TUSK_DB_ENCRYPTION` set at all stops the server at start-up, and so does a database that still holds a value sealed under
  the operator key, or a Desk sealed with an age key (`src/db/old-encryption.ts`). Each refusal says what to do, and the database is left as it was for
  the version before to read. A list key in the age form is refused by sync.
- **What is gone:** the operator key's sealing and its `encrypt-data` tool, `TUSK_TEST_OPERATOR`, the Desk field form `{ o }`, the age key's reader, its
  prompt, the move of a Desk off it (`/api/encryption/rewrapped`) and the `age-encryption` dependency. `TUSK_ENCRYPTION_KEY` stays: it seals stored
  credentials and core's tokens. `content.ts` keeps the list of which workspace columns are content, which its test holds the schema to.
- **What it gives up:** an instance with many people would have each of them export and import, rather than move while they work. A workspace made plain
  before 0.7 and never exported stays as it is, readable by the server, until it is exported and imported; nothing moves it.
- **Rejected:** building the moves of §7.2 and §7.3 for one instance that can be exported; keeping the readers for a release (they would ship in the
  same release as their removal, since nothing between 0.6 and this is released).

## Amendment 4: names and addresses are not sealed at rest (task 20.7, 2026-12-18)

- **Settled 3 is withdrawn.** `sovereign`'s research on data at rest (`docs/research/0006-data-at-rest.md`) weighs sealing core's email and name
  columns with a blind index (its option D) and recommends against it: better-auth reads and writes the address itself on every sign-in path, the
  Directory cannot search a name it cannot read, and while the key is on the same disk it protects only against someone who has the database alone,
  whom the database's own protections already cover. It recommends full-disk encryption instead. `@sovereignfs/auth` is that code, and what
  `sovereign` decides for it is not patched here.
- **So:** a person's name and address stay in the auth store as the package keeps them, as in core and every app on the package. They were never
  content: the marker test (task 20.8) holds content to its promise, and leaves them out. An operator who wants them protected on disk encrypts the
  disk.
- **Reopened** if `sovereign` decides otherwise for its package.
