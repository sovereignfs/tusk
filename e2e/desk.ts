import { build } from 'esbuild';
import type { Page } from '@playwright/test';
import type { PulledRow } from '../src/sync/format';

/**
 * The Desk as another device of the same person reaches it (RFC 0001 §3.2). **Every Desk is sealed in the browser,** so a test can neither write a plain
 * row to `/api/sync` (the server refuses it, as it should) nor read a title back from what the server holds. These do what a device does, in the page and
 * with the app's own code: the Desk key this page keeps (`src/cipher/vault.ts`), `DeskCipher` to seal a mutation or open what was pulled, and the route the
 * device itself calls. The page must be signed in with its keys open, and is waited for until it keeps the Desk key. Nothing is written to the page's own
 * working copy.
 */

let bundle: Promise<string> | undefined;
const script = () =>
  (bundle ??= build({
    stdin: {
      contents: `
        import { DeskCipher } from './src/local/seal';
        import { loadDeskKey } from './src/cipher/vault';
        import { IDENTITY_KEY, parseIdentity } from './src/identity';
        import { PROTOCOL_VERSION } from './src/sync/format';

        const call = async (body) => {
          const reply = await fetch('/api/sync', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ protocol: PROTOCOL_VERSION, ...body }),
          });
          if (!reply.ok) throw new Error('sync answered ' + reply.status);
          return reply.json();
        };
        const pullAll = async () => {
          const rows = [];
          let cursor = 0;
          for (;;) {
            const answer = await call({ cursor, mutations: [], limit: 2000 });
            rows.push(...answer.pull.rows);
            cursor = answer.pull.cursor;
            if (!answer.pull.more) return rows;
          }
        };
        // What DeskCipher asks of a database, over rows in memory: the lists and the rows a change touches.
        const memory = (rows) => {
          const at = new Map(rows.map((row) => [row.table + '\\u0000' + row.id, row]));
          return {
            get: async (table, id) => at.get(table + '\\u0000' + id),
            getAll: async (table) => rows.filter((row) => row.table === table),
          };
        };
        const cipher = async () => {
          const me = parseIdentity(localStorage.getItem(IDENTITY_KEY));
          if (!me) throw new Error('no one is signed in on this page');
          // A page that has just opened the Desk keeps its key a moment later: waited for, as a person would wait for the Desk.
          let key;
          for (let waited = 0; !(key = await loadDeskKey(me.id)) && waited < 15000; waited += 250)
            await new Promise((resolve) => setTimeout(resolve, 250));
          if (!key) throw new Error('this page does not keep the Desk key: open the Desk first');
          return new DeskCipher(key);
        };
        window.tuskDesk = {
          async pull() {
            const rows = await pullAll();
            return (await cipher()).openRows(memory(rows), rows);
          },
          async send(mutations) {
            const desk = await cipher();
            const db = memory(await pullAll());
            const sealed = [];
            for (const mutation of mutations) sealed.push(...(await desk.seal(db, mutation)));
            return call({ cursor: 0, mutations: sealed, limit: 1 });
          },
        };
      `,
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    write: false,
  }).then((result) => result.outputFiles[0]?.text ?? ''));

async function ready(page: Page) {
  if (await page.evaluate(() => 'tuskDesk' in window)) return;
  // Evaluated, not added as a script tag: the page's policy allows only scripts with its nonce, and a tool's evaluation is not a script of the page.
  await page.evaluate(await script());
}

/** Everything the server holds of this account's Desk, its fields opened: as a device that starts from nothing reads it. */
export async function deskOnServer(page: Page): Promise<PulledRow[]> {
  await ready(page);
  return page.evaluate(() =>
    (window as unknown as { tuskDesk: { pull(): Promise<PulledRow[]> } }).tuskDesk.pull(),
  );
}

export interface SyncAnswer {
  readonly results: { mutationId: string; status: string; code?: string; seq?: number }[];
}

/** Sends mutations written in the clear as another device of this person would: sealed first, under the Desk's keys. Gives the server's answer. */
// Mutations as a test writes them, in the clear: the route checks their form, so a test need not spell out the types.
export async function sendAsDevice(page: Page, mutations: object[]): Promise<SyncAnswer> {
  await ready(page);
  return page.evaluate(
    (sent) =>
      (window as unknown as { tuskDesk: { send(m: object[]): Promise<SyncAnswer> } }).tuskDesk.send(
        sent,
      ),
    mutations,
  );
}
