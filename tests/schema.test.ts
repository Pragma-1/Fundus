import "./setup-env";
import { describe, expect, it } from "vitest";
import { all, one, ready, run, sql } from "@/lib/db";
import { migrate, SCHEMA_VERSION, TABLES } from "@/lib/schema";
import { TABLES as BACKED_UP } from "@/lib/backup";
import { db } from "./pg";

describe("database schema", () => {
  it("a new database is at the newest schema with every table; starting again changes nothing", async () => {
    await ready();
    expect(SCHEMA_VERSION).toBe(3);
    expect((await one<{ version: number }>(sql`SELECT version FROM schema_info`))!.version).toBe(3);
    const have = (
      await all<{ table_name: string }>(
        sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      )
    ).map((r) => r.table_name);
    expect(have.sort()).toEqual([...TABLES, "erasures", "schema_info"].sort());
    await migrate();
    await migrate();
    expect((await all(sql`SELECT version FROM schema_info`)).length).toBe(1);
  });

  it("every column of the backed-up tables is in the backup, and nothing else", async () => {
    for (const [t, cols] of Object.entries(BACKED_UP)) {
      const db = (
        await all<{ column_name: string }>(
          sql`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ${t}`,
        )
      ).map((r) => r.column_name);
      expect([...cols].sort(), t).toEqual(db.sort());
    }
  });

  it("a database from a newer version is refused instead of being changed", async () => {
    await run(sql`UPDATE schema_info SET version = 4`);
    await expect(migrate()).rejects.toThrow(/newer Fundus \(schema 4, this build knows 3\)/);
    await run(sql`UPDATE schema_info SET version = 3`);
    await migrate();
  });

  it("a database of 1.0 (schema 1) is brought up to date and keeps its pages", async () => {
    const t = Math.floor(Date.now() / 1000);
    await run(
      sql`INSERT INTO pages(slug, title, content, rev, created_at, updated_at) VALUES ('alt', 'Alt', 'Text', 1, ${t}, ${t})`,
    );
    // back to what 1.0 left behind
    for (const tb of [
      "search_idx_tr",
      "trash_translation_revisions",
      "trash_translations",
      "page_translation_revisions",
      "page_translations",
    ])
      await db().prepare(`DROP TABLE ${tb}`).run();
    await run(sql`ALTER TABLE pages DROP COLUMN lang`);
    await run(sql`ALTER TABLE trash DROP COLUMN lang`);
    for (const tb of ["pages", "trash", "media"]) await db().prepare(`ALTER TABLE ${tb} DROP COLUMN folder`).run();
    await run(sql`UPDATE schema_info SET version = 1`);
    await migrate();
    expect((await one<{ version: number }>(sql`SELECT version FROM schema_info`))!.version).toBe(3);
    expect(await one(sql`SELECT slug, title, lang FROM pages WHERE slug = 'alt'`)).toEqual({
      slug: "alt",
      title: "Alt",
      lang: null,
    });
    // every page got a picture folder of its own
    const folders = await all<{ folder: string }>(sql`SELECT folder FROM pages`);
    expect(folders.length).toBeGreaterThan(0);
    expect(folders.every((f) => /^[0-9a-f]{32}$/.test(f.folder))).toBe(true);
    expect(new Set(folders.map((f) => f.folder)).size).toBe(folders.length);
    await expect(run(sql`UPDATE pages SET folder = 'x' WHERE slug = 'alt'`)).rejects.toThrow();
    const have = (
      await all<{ table_name: string }>(
        sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      )
    ).map((r) => r.table_name);
    expect(have.sort()).toEqual([...TABLES, "erasures", "schema_info"].sort());
    await expect(run(sql`UPDATE pages SET lang = 'deutsch' WHERE slug = 'alt'`)).rejects.toThrow();
  });
});
