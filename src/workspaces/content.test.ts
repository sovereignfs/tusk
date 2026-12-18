import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import * as workspaceTables from '../db/schema/sqlite/workspaces';
import { CONTENT_COLUMNS, STRUCTURAL_TEXT_COLUMNS } from './content';

/**
 * **The schema is asked for its columns** (RFC 0001 §2): a text column of a workspace table that is neither content nor structure fails here, so a new column
 * is decided in `content.ts` (sealed in the browser, or readable to the server), and not left plain by omission.
 */

describe('the workspace schema and the content boundary', () => {
  const tables = Object.values(workspaceTables).flatMap((value) => {
    try {
      const config = getTableConfig(value as never);
      return [
        {
          name: config.name,
          text: config.columns.filter((c) => c.dataType === 'string').map((c) => c.name),
        },
      ];
    } catch {
      return [];
    }
  });

  it('puts every text column of every workspace table on one side: content or structure', () => {
    for (const table of tables) {
      const content: readonly string[] =
        (CONTENT_COLUMNS as Record<string, readonly string[]>)[table.name] ?? [];
      const structural = STRUCTURAL_TEXT_COLUMNS[table.name] ?? [];
      const unclassified = table.text.filter(
        (c) => !content.includes(c) && !structural.includes(c),
      );
      expect(
        unclassified,
        `${table.name}: decide each of these in src/workspaces/content.ts`,
      ).toEqual([]);
      // And nothing is on both sides, or listed that the table does not have.
      expect(content.filter((c) => structural.includes(c))).toEqual([]);
      for (const c of [...content, ...structural])
        expect(table.text, `${table.name}.${c}`).toContain(c);
    }
  });

  it('names a table of the schema for every table it lists', () => {
    const names = tables.map((t) => t.name);
    for (const name of Object.keys(CONTENT_COLUMNS)) expect(names).toContain(name);
    for (const name of Object.keys(STRUCTURAL_TEXT_COLUMNS)) expect(names).toContain(name);
  });
});
