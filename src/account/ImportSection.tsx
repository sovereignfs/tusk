'use client';

import { useState } from 'react';
import { useContentKeys } from '../boards/content-keys';
import { useWorkspaces } from '../boards/workspaces';
import { hasSealed } from '../cipher/sealed-form';
import { openFile } from '../portability/open-file';
import { sealImport, serverPart } from '../portability/seal-import';
import { serialise } from '../portability/format';
import { cardCount, checkCount, listsOf } from '../local/store';
import { importDesk, type ImportedDesk } from '../portability/import-desk';
import {
  MAX_FILE_BYTES,
  type Summary,
  describeSummary,
  summarise,
  validateFile,
} from '../portability/validate';
import type { DeskPart, TuskExport } from '../portability/format';
import { unsealDesk } from '../portability/unseal';
import { useKey } from '../screens/KeyContext';
import { useSync } from '../sync/react';
import { Alert, Button, FormField, Select } from '@sovereignfs/ui';
import styles from './Account.module.css';

const ids = { newId: () => crypto.randomUUID() };

type Stage =
  | { kind: 'idle' }
  | { kind: 'refused'; error: string }
  | {
      kind: 'ready';
      source: string;
      file: TuskExport;
      summary: Summary;
      /** What was changed or left behind in reading another app's file, said before anything is written. */
      converted: readonly string[] | undefined;
    }
  | { kind: 'working' }
  | { kind: 'done'; message: string }
  | { kind: 'failed'; message: string };

/**
 * Settings, Data, Import (DESIGN.md §20.2). A file is read and checked here, **before anything is asked or written**, and what it holds is said ("your Desk:
 * 3 lists, 40 cards; 1 workspace, 4 boards, 312 cards") and the person asked, since importing twice makes two copies. **It always creates:** Desk lists are
 * added to the Desk, through sync like any change, so it works with no network; a board goes into a workspace the person chooses and workspaces are made
 * with them as owner, by the server, in one transaction, which needs a connection and says so. A file that is refused changes nothing.
 */
export function ImportSection() {
  const client = useSync();
  const workspaces = useWorkspaces();
  const key = useKey();
  const { ringOf, fromRecord, sealing, newKey } = useContentKeys();
  const [stage, setStage] = useState<Stage>({ kind: 'idle' });
  const [target, setTarget] = useState('');

  async function choose(file: File | undefined) {
    if (!file) return;
    setTarget('');
    if (file.size > MAX_FILE_BYTES)
      return setStage({ kind: 'refused', error: 'the file is over 50 MB' });
    let source = await file.text();
    // A backup holds sealed workspaces and boards, with this person's records of their keys (task 20.5): opened here, with their app key, before
    // anything else reads it. The server takes nothing sealed.
    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch {
      parsed = undefined;
    }
    if (parsed !== undefined && hasSealed(parsed)) {
      const opened = await openFile(parsed, ringOf, fromRecord);
      if (!opened.ok)
        return setStage({
          kind: 'refused',
          error:
            'it holds sealed boards that your key does not open: it may be a backup of another account, or your key is not open on this device',
        });
      source = JSON.stringify(opened.value);
    }
    const read = validateFile(source);
    if (!read.ok) return setStage({ kind: 'refused', error: read.error });
    setStage({
      kind: 'ready',
      source,
      file: read.file,
      summary: summarise(read.file),
      converted: read.converted,
    });
  }

  /** The Desk's part as mutations, worked out against what the Desk has: pure, and nothing is committed here. */
  async function deskPart(part: DeskPart | undefined): Promise<ImportedDesk | undefined> {
    if (!part) return undefined;
    const existing = await client.read(async (db) => ({
      lists: await listsOf(db),
      listRows: (await db.getAll('desk_list')).length,
      cardRows: await cardCount(db),
      checkRows: await checkCount(db),
      seriesRows: (await db.getAll('desk_series')).length,
    }));
    return importDesk(part, existing, ids);
  }

  async function run() {
    if (stage.kind !== 'ready') return;
    const { file } = stage;
    setStage({ kind: 'working' });
    try {
      // A Desk sealed with a key (a backup of an account that has one) is opened with the key this Desk has, and imported like any other under new ids, which
      // are then sealed again under the new lists' keys. Without the key, or with another, it says so and writes nothing.
      let deskSource = file.desk;
      if (file.sealedDesk) {
        const cipher = key.cipher;
        if (cipher === undefined)
          return setStage({
            kind: 'failed',
            message:
              'This file holds a sealed Desk, and your Desk needs to be open on this device to read it. Unlock Tusk, then import it. Nothing was imported.',
          });
        const opened = await unsealDesk(file.sealedDesk, (wrapped, listId) =>
          cipher.openListKey(wrapped, listId),
        );
        if (!opened.ok)
          return setStage({
            kind: 'failed',
            message:
              opened.reason === 'wrong_key'
                ? 'This file was sealed by another account, or with the key your Desk had before it moved to your Tusk key. Nothing was imported.'
                : 'This file could not be opened with your key. It may be damaged. Nothing was imported.',
          });
        deskSource = opened.desk;
      } else if (file.desk && (key.status === 'locked' || key.status === 'old-key')) {
        return setStage({
          kind: 'failed',
          message: 'Open your Desk on this device first, then import. Nothing was imported.',
        });
      }
      const desk = await deskPart(deskSource);
      if (desk && !desk.ok)
        return setStage({
          kind: 'failed',
          message: `Your Desk would have more ${desk.reason} than an account can hold. Nothing was imported.`,
        });
      const serverSide = file.scope !== 'desk';
      let said = '';
      if (serverSide) {
        const workspace = file.scope === 'board' ? target : '';
        if (file.scope === 'board' && workspace === '')
          return setStage({ kind: 'failed', message: 'Choose a workspace for the board.' });
        // Only the server's part goes, and for a person whose new boards are sealed, sealed here for its new rows (task 20.5).
        let body: string;
        try {
          body = serialise(
            sealing
              ? await sealImport(file, async (scope, scopeId) => {
                  const made = await newKey(scope, scopeId);
                  const ring = ringOf(scope, scopeId);
                  if (!made || !ring) throw new Error('no key');
                  return { ring, record: made.record };
                })
              : serverPart(file),
          );
        } catch {
          return setStage({
            kind: 'failed',
            message:
              'Your key is not open on this device, so this cannot be imported yet. Nothing was imported.',
          });
        }
        const query = new URLSearchParams();
        if (workspace) query.set('workspace', workspace);
        if (sealing) query.set('sealed', '1');
        const reply = await fetch(`/api/import${query.size > 0 ? `?${query}` : ''}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
        });
        if (!reply.ok) {
          const body = (await reply.json().catch(() => ({}))) as { error?: string };
          return setStage({
            kind: 'failed',
            message: `The server did not import it (${body.error ?? reply.status}). Nothing was imported.`,
          });
        }
        const made = (await reply.json()) as {
          workspaces: number;
          boards: number;
          cards: number;
          peopleDropped: number;
        };
        said = `${made.workspaces > 0 ? `${made.workspaces} workspace${made.workspaces === 1 ? '' : 's'}, ` : ''}${made.boards} board${made.boards === 1 ? '' : 's'}, ${made.cards} card${made.cards === 1 ? '' : 's'}`;
        if (made.peopleDropped > 0)
          said += `. ${made.peopleDropped} ${made.peopleDropped === 1 ? 'person who is' : 'people who are'} not in the workspace ${made.peopleDropped === 1 ? 'was' : 'were'} not assigned`;
        await workspaces.reload();
      }
      if (desk?.ok) {
        for (const mutation of desk.mutations) await client.commit(mutation);
        said = `${desk.counts.lists} list${desk.counts.lists === 1 ? '' : 's'}, ${desk.counts.cards} card${desk.counts.cards === 1 ? '' : 's'} added to your Desk${said ? `; ${said}` : ''}`;
      }
      setStage({ kind: 'done', message: `Imported: ${said}.` });
    } catch {
      setStage({
        kind: 'failed',
        message: 'That needs a connection. Nothing was imported.',
      });
    }
  }

  const choosable = workspaces.workspaces;
  return (
    <div className={styles.group}>
      <h2>Import</h2>
      <p>
        Choose a file made by Export, or the file the Sovereign Tasks plugin saves. Importing always
        adds: it never replaces or merges, so importing the same file twice makes two copies.
        Comments and activity are kept in the file as a record and are not imported.
      </p>
      <input
        type="file"
        accept="application/json,.json"
        aria-label="File to import"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Cleared once it is held, so that choosing the same file again (to import it twice) is a choice the browser tells us of.
          event.target.value = '';
          void choose(file);
        }}
      />
      {stage.kind === 'refused' ? (
        <Alert variant="warning">
          This file cannot be imported: {stage.error}. Nothing was changed.
        </Alert>
      ) : null}
      {stage.kind === 'ready' ? (
        <div className={styles.group}>
          <p role="status">
            This file holds {describeSummary(stage.summary)}
            {stage.summary.people > 0
              ? `. ${stage.summary.people} ${stage.summary.people === 1 ? 'person is' : 'people are'} named in it; anyone who is not a member of the workspace it goes into will not be assigned`
              : ''}
            .
          </p>
          {stage.converted ? (
            <div>
              <p>This is a Sovereign Tasks file, and it was read as a Desk:</p>
              <ul aria-label="What was changed">
                {stage.converted.length === 0 ? (
                  <li>Everything in it is carried as it is.</li>
                ) : null}
                {stage.converted.map((each) => (
                  <li key={each}>{each}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {stage.file.scope === 'board' ? (
            <FormField label="Into which workspace?">
              {(field) => (
                <Select
                  {...field}
                  value={target}
                  onChange={(event) => setTarget(event.target.value)}
                >
                  <option value="">Choose a workspace…</option>
                  {choosable.map((workspace) => (
                    <option key={workspace.id} value={workspace.id}>
                      {workspace.name}
                    </option>
                  ))}
                </Select>
              )}
            </FormField>
          ) : null}
          <div className={styles.row}>
            <Button
              disabled={stage.file.scope === 'board' && target === ''}
              onClick={() => void run()}
            >
              Import
            </Button>
            <Button variant="secondary" onClick={() => setStage({ kind: 'idle' })}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {stage.kind === 'working' ? <p role="status">Importing…</p> : null}
      {stage.kind === 'done' ? <p role="status">{stage.message}</p> : null}
      {stage.kind === 'failed' ? <Alert variant="warning">{stage.message}</Alert> : null}
    </div>
  );
}
