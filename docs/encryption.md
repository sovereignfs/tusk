# Encryption: what it covers, and what it does not

**Your Desk and your boards are sealed in your browser,** so that the server keeps only ciphertext of what you write. There is nothing to turn on, choose
or save. ([`DESIGN.md`](../DESIGN.md) §9 is the design, and [RFC 0001](rfcs/0001-the-suites-sign-in-and-encryption.md) the decision.) **Not yet audited.**

## Your key

Tusk has one key of yours, which the server never holds. On an instance that runs alone, your password makes it the first time you sign in and opens it on
each device after, and Tusk shows you a **recovery kit** once: keep it, since it is the only way back if you forget your password. Through Sovereign,
Sovereign gives Tusk your key. A device keeps what opens your Desk until you sign out of it, so your Desk opens offline.

## What it covers

- **Your Desk:** the titles, descriptions, checklist items, list names and colours, repeat rules, dates, stars and times of your lists and cards. Search,
  counts and repeating cards work as before, because they happen in your browser.
- **Workspaces and boards made on this version:** their names, lists, cards, descriptions, checklists, comments, labels and what activity and notices
  say, sealed under keys only the people on them hold. Someone added is given the key by the Tusk of anyone who has it open; someone removed is not given
  the next one, though what they read before stays theirs.
- **Published boards:** the board's key is in its address after `#`, which a browser never sends to the server, and the page opens in the visitor's
  browser.

The server can still see **that things exist and when they change**: ids, which list a card is in, positions, who is on a board, when something was
deleted, how many cards you have, the size and timing of each change, and the dates of board cards (so that the Planner and reminders work). Colours stay
readable too. Whoever runs it can see how much you use it, and not what you wrote.

## What it does not cover

- **A workspace made plain before this version.** It stays readable by the server until it is exported and imported.
- **What was written before.** Older database backups, and files already committed to a backup repository, stay as readable as they were.
- **A server that cheats.** A key in your browser protects what is stored. It cannot protect you from a server that sends your browser altered code to take
  the key: your browser runs whatever the server sends. This is true of every web app that encrypts in the browser, and the answer to it is to trust whoever
  runs the server, or to run it yourself. Running alone, Tusk's server also says whose keys are whose when a key is handed on; Tusk remembers each
  person's key the first time and refuses a change.
- **A shared computer.** Your Desk stays on a device until you sign out of it.

## What it changes

- **Export** is made in your browser, as plain JSON in your hands, with a warning.
- **Backups to git** hold what is sealed as it is stored, with your records of the keys, so a backup is as private as the database. Importing one needs
  your key.
- **Reminders** for your Desk work from times only. Your device tells the server _when_ a card is due (an instant, with no card and no count), and the
  server wakes your device then; email and the bell say only "You have cards due". If you choose it on a device, a reminder there can name the card: that
  device then gives Tusk's service worker the Desk's list keys (not your own key), kept until you turn it off or sign out. Notices about boards that leave
  Tusk (push, email, Sovereign's bell) never quote what a card or a board is called.

## The server's own key

`TUSK_ENCRYPTION_KEY` is not yours: it seals the credentials Tusk keeps (a repository's token, the token Sovereign gives each person), on the server. Until
0.6 an instance could also have the server seal everything with it (`TUSK_DB_ENCRYPTION=on`); that is gone, and such an instance is brought over by export
and import ([`deploy/README.md`](../deploy/README.md)).
