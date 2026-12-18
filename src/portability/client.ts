import type { RingOf } from '../cipher/open-tree';
import type { SyncClient } from '../sync/client';
import { type FromRecord, openFile } from './open-file';
import { allDeskRows } from '../local/store';
import {
  type TuskExport,
  type WorkspacePart,
  buildDesk,
  envelope,
  fileNameOf,
  serialise,
} from './format';

/**
 * The browser's half of an export (DESIGN.md §20.1). **The Desk is made here, from the working copy,** so that it is the same on any encryption mode and
 * works with no network; if there is one it is synced first, so that the file has what the person has done on their other devices. "Everything" joins that
 * to the server's part (the workspaces the person owns), and needs the network for it.
 */
export async function deskFile(client: SyncClient, now = new Date()): Promise<TuskExport> {
  // Online, what other devices wrote comes first; offline, `sync` answers `offline` and the copy is what there is.
  if (typeof navigator === 'undefined' || navigator.onLine !== false) await client.sync();
  const rows = await client.read(allDeskRows);
  return envelope('desk', { desk: buildDesk(rows) }, now);
}

/** What opens a sealed workspace or board in the server's part (task 20.5): the keyrings this person holds, or the records the file carries. */
export interface FileKeys {
  readonly ringOf: RingOf;
  readonly fromRecord: FromRecord;
}

/** Thrown for a file with something in it this device cannot open yet: saving it would make a file that says less than it seems to. */
export class NotOpened extends Error {
  constructor() {
    super('a sealed part of it could not be opened');
  }
}

/** The server's part, opened here: sealed workspaces and boards come with the exporter's records, and leave as plain text with none. */
async function fromServer<T>(path: string, keys: FileKeys): Promise<T> {
  const reply = await fetch(path, { cache: 'no-store' });
  if (!reply.ok) throw new Error('the server could not be reached');
  const opened = await openFile((await reply.json()) as T, keys.ringOf, keys.fromRecord);
  if (!opened.ok) throw new NotOpened();
  return opened.value;
}

/** The Desk, and every workspace the person owns. Throws if the server cannot be reached: a file that said "everything" and had not all of it would lie. */
export async function everythingFile(
  client: SyncClient,
  keys: FileKeys,
  now = new Date(),
): Promise<TuskExport> {
  const desk = (await deskFile(client, now)).desk;
  const server = await fromServer<{ workspaces?: WorkspacePart[] }>(
    '/api/export?scope=owned',
    keys,
  );
  return envelope(
    'everything',
    { ...(desk ? { desk } : {}), workspaces: server.workspaces ?? [] },
    now,
  );
}

/** A board or a workspace, made by the server (DESIGN.md §20.1) and opened here (task 20.5), saved as `save` saves any file. */
export async function containerFile(
  scope: 'board' | 'workspace',
  id: string,
  keys: FileKeys,
): Promise<TuskExport> {
  return fromServer<TuskExport>(`/api/export?scope=${scope}&id=${encodeURIComponent(id)}`, keys);
}

/** Saves a file as the browser saves a download, named `tusk-<scope>-<date>.json`. */
export function save(file: TuskExport, now = new Date()): void {
  const blob = new Blob([serialise(file)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileNameOf(file.scope, now);
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
