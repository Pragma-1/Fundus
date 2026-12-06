import { all, one, run, sql, syncIdentity, tx, wipe, now, type Sql, type WipeTable } from "./db";
import { HttpError } from "./validate";
import { publish } from "./events";
import { assertParentOk, getPage, getPageById, saveLinks, uniqueSlug, type PageRow } from "./pages";
import { effectiveAccess, hiddenPages, type Level } from "./access";
import { getSettings } from "./settings";
import { reindexVersions } from "./translation";
import { deleteFolders, FOLDER_RE, newFolder } from "./media";

/** Deleted pages stay in the trash this long, then they are removed for good by the hourly job. */
export const TRASH_DAYS = 30;

export type TrashRow = {
  id: number;
  page_id: number;
  slug: string;
  title: string;
  rev: number;
  deleted_at: number;
  deleted_by_name: string | null;
  author: string | null;
  parent_title: string | null;
  size: number;
  access: number;
};

/**
 * Moves a page and its whole history into the trash, in one transaction. Revisions are copied
 * with INSERT … SELECT, so even a page with hundreds of large versions never passes through JS.
 * Sub-pages are not deleted: they move to the top level (as before), and the trash remembers
 * them so a restore can put them back under the page. A private page's sub-pages keep its level
 * (they'd otherwise become public at the top level); the trash keeps the level the page had.
 */
export async function trashPage(slug: string, userId: number | null): Promise<PageRow | null> {
  const t = now();
  let eff: Level = 0;
  const page = await tx(async () => {
    const p = await getPage(slug);
    if (!p) return null;
    eff = await effectiveAccess(p.id);
    const children = (await all<{ id: number }>(sql`SELECT id FROM pages WHERE parent_id = ${p.id}`)).map((c) => c.id);
    if (eff > 0) await run(sql`UPDATE pages SET access = GREATEST(access, ${eff}) WHERE parent_id = ${p.id}`);
    const r = await one<{ id: number }>(
      sql`INSERT INTO trash(page_id, slug, title, parent_id, position, content, rev, created_by, updated_by,
            created_at, updated_at, system_key, children, deleted_by, deleted_at, access, lang, folder)
          SELECT id, slug, title, parent_id, position, content, rev, created_by, updated_by, created_at, updated_at,
            system_key, ${JSON.stringify(children)}, ${userId}, ${t}, ${eff}, lang, folder
          FROM pages WHERE id = ${p.id} RETURNING id`,
    );
    await run(
      sql`INSERT INTO trash_revisions(trash_id, orig_id, rev, title, content, author_id, created_at, comment, restored_from)
          SELECT ${r!.id}, id, rev, title, content, author_id, created_at, comment, restored_from
          FROM page_revisions WHERE page_id = ${p.id}`,
    );
    // its language versions go along, with their histories
    await run(
      sql`INSERT INTO trash_translations(trash_id, lang, title, content, rev, source_rev, created_by, updated_by,
            created_at, updated_at)
          SELECT ${r!.id}, lang, title, content, rev, source_rev, created_by, updated_by, created_at, updated_at
          FROM page_translations WHERE page_id = ${p.id}`,
    );
    await run(
      sql`INSERT INTO trash_translation_revisions(trash_id, lang, orig_id, rev, title, content, author_id, created_at,
            comment, restored_from)
          SELECT ${r!.id}, lang, id, rev, title, content, author_id, created_at, comment, restored_from
          FROM page_translation_revisions WHERE page_id = ${p.id}`,
    );
    await run(sql`DELETE FROM pages WHERE id = ${p.id}`); // revisions, versions, links and search entries cascade
    return p;
  });
  if (page) publish({ type: "page.deleted", slug: page.slug, access: eff });
  return page;
}

/**
 * Moves several pages to the trash at once, all or nothing. Sub-pages go first (deepest first),
 * so a page and its selected sub-pages land in the trash with their chapter links intact and a
 * later restore puts them back together. Sub-pages that weren't selected move to the top level,
 * as with a single delete. `allowed` decides per page (author or administrator); if any page is
 * not allowed, nothing is deleted.
 */
export async function trashPages(
  slugs: string[],
  userId: number,
  level: Level,
  allowed: (p: { created_by: number | null }) => boolean,
): Promise<{ trashed: { slug: string; title: string }[]; missing: number }> {
  const asked = slugs.length;
  return tx(async () => {
    // pages this person may not see don't exist for them: counted as missing, never deleted
    const hidden = await hiddenPages(level);
    if (hidden.size) {
      const gone = new Set(
        (
          await all<{ slug: string }>(
            sql`SELECT slug FROM pages WHERE slug = ANY(${slugs}::text[]) AND id = ANY(${[...hidden]}::bigint[])`,
          )
        ).map((r) => r.slug),
      );
      slugs = slugs.filter((x) => !gone.has(x));
    }
    const rows = await all<{ id: number; slug: string; title: string; created_by: number | null; depth: number }>(
      sql`WITH RECURSIVE up(id, cur, d) AS (
            SELECT id, parent_id, 1 FROM pages WHERE slug = ANY(${slugs}::text[])
            UNION ALL SELECT up.id, p.parent_id, up.d + 1 FROM up JOIN pages p ON p.id = up.cur WHERE up.d < 50
          )
          SELECT p.id, p.slug, p.title, p.created_by, MAX(up.d) AS depth
          FROM up JOIN pages p ON p.id = up.id GROUP BY p.id, p.slug, p.title, p.created_by`,
    );
    if (rows.some((r) => !allowed(r)))
      throw new HttpError(403, "You can only delete pages you created. Nothing was deleted.");
    rows.sort((a, b) => b.depth - a.depth || a.id - b.id);
    const trashed: { slug: string; title: string }[] = [];
    for (const r of rows) if (await trashPage(r.slug, userId)) trashed.push({ slug: r.slug, title: r.title });
    return { trashed, missing: asked - trashed.length };
  });
}

/** What's in the trash, for someone at `level` (deleted private pages only for those who saw them). */
export async function listTrash(level: Level): Promise<TrashRow[]> {
  const hidden = await hiddenPages(level);
  return all<TrashRow>(
    sql`SELECT t.id, t.page_id, t.slug, t.title, t.rev, t.deleted_at, length(t.content) AS size, t.access,
          du.username AS deleted_by_name, cu.username AS author,
          CASE WHEN ${hidden.size ? sql`pp.id = ANY(${[...hidden]}::bigint[])` : sql`FALSE`} THEN NULL ELSE pp.title END
            AS parent_title
        FROM trash t LEFT JOIN users du ON du.id = t.deleted_by LEFT JOIN users cu ON cu.id = t.created_by
        LEFT JOIN pages pp ON pp.id = t.parent_id
        WHERE t.access <= ${level}
        ORDER BY t.deleted_at DESC, t.id DESC LIMIT 500`,
  );
}

export const trashCount = async (level: Level) =>
  (await one<{ n: number }>(sql`SELECT COUNT(*) AS n FROM trash WHERE access <= ${level}`))?.n ?? 0;

/** Route parameter → trash id; anything odd is simply "not in the trash". */
export function trashId(s: string): number {
  if (!/^[1-9]\d{0,15}$/.test(s) || !Number.isSafeInteger(Number(s)))
    throw new HttpError(404, "This page is no longer in the trash.");
  return Number(s);
}

export type TrashItem = {
  id: number;
  page_id: number;
  slug: string;
  title: string;
  parent_id: number | null;
  position: number;
  content: string;
  rev: number;
  created_by: number | null;
  updated_by: number | null;
  created_at: number;
  updated_at: number;
  system_key: string | null;
  children: string;
  deleted_by: number | null;
  deleted_at: number;
  /** the level the page had when it was deleted */
  access: number;
  /** the language it was written in */
  lang: string | null;
  /** its picture folder: the pictures wait in the trash with it (null: a new one on restore) */
  folder: string | null;
};

/** One item of the trash, if someone at `level` may see it (null = internal, no check). */
export const getTrashItem = (id: number, level: Level | null) =>
  one<TrashItem>(sql`SELECT * FROM trash WHERE id = ${id} ${level === null ? sql`` : sql`AND access <= ${level}`}`);

/** Parses the stored child list defensively — it is our own JSON, but a restored backup is input too. */
function childIds(raw: string): number[] {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((n): n is number => Number.isSafeInteger(n) && n > 0).slice(0, 5000) : [];
  } catch {
    return [];
  }
}

/**
 * Puts a page back with its whole history. Keeps the old address unless another page took it
 * meanwhile (then "-2" etc.), the old chapter if it still exists (else the top level), and pulls
 * former sub-pages back under it — but only those still at the top level, so nothing that was
 * filed elsewhere in the meantime is moved.
 */
export async function restoreFromTrash(id: number, level: Level): Promise<{ page: PageRow; slugChanged: boolean }> {
  let eff: Level = 0;
  const res = await tx(async () => {
    const item = await getTrashItem(id, level);
    if (!item) throw new HttpError(404, "This page is no longer in the trash.");
    const page = await reinsertPage(
      {
        ...item,
        revisions: sql`SELECT orig_id, rev, title, content, author_id, created_at, comment, restored_from
                       FROM trash_revisions WHERE trash_id = ${id}`,
        versions: sql`SELECT lang, title, content, rev, source_rev, created_by, updated_by, created_at, updated_at
                      FROM trash_translations WHERE trash_id = ${id}`,
        versionRevisions: sql`SELECT lang, orig_id, rev, title, content, author_id, created_at, comment, restored_from
                              FROM trash_translation_revisions WHERE trash_id = ${id}`,
      },
      childIds(item.children),
    );
    await run(sql`DELETE FROM trash WHERE id = ${id}`);
    eff = await effectiveAccess(page.page.id);
    return page;
  });
  publish({ type: "page.created", slug: res.page.slug, rev: res.page.rev, access: eff });
  return res;
}

/**
 * Inserts a page (from the trash or from a backup) with its revisions, inside the caller's
 * transaction. Shared by trash restore and single-page backup restore, so both behave the same.
 * `revisions` is a query returning (orig_id, rev, title, content, author_id, created_at, comment, restored_from).
 */
export async function reinsertPage(
  item: Omit<TrashItem, "id" | "children" | "deleted_by" | "deleted_at"> & {
    revisions: Sql;
    /** language versions: (lang, title, content, rev, source_rev, created_by, updated_by, created_at, updated_at) */
    versions?: Sql;
    /** their revisions: (lang, orig_id, rev, title, content, author_id, created_at, comment, restored_from) */
    versionRevisions?: Sql;
  },
  children: number[],
): Promise<{ page: PageRow; slugChanged: boolean }> {
  const slug = await uniqueSlug(item.slug);
  let parentId: number | null = item.parent_id;
  if (parentId !== null) {
    try {
      await assertParentOk(null, parentId, null);
    } catch {
      parentId = null;
    }
  }
  // the old id keeps links from the event stream and old backups stable, when it's still free
  const idFree = !(await one(sql`SELECT 1 FROM pages WHERE id = ${item.page_id}`));
  // its pictures: the old folder, unless a page has it again (a restored backup); then a new one
  const folder =
    item.folder && FOLDER_RE.test(item.folder) && !(await one(sql`SELECT 1 FROM pages WHERE folder = ${item.folder}`))
      ? item.folder
      : newFolder();
  // a built-in page key must stay unique; if a new copy exists, the restored one is a normal page
  const sysKey =
    item.system_key && !(await one(sql`SELECT 1 FROM pages WHERE system_key = ${item.system_key}`))
      ? item.system_key
      : null;
  const r = await one<{ id: number }>(
    sql`INSERT INTO pages(id, slug, title, parent_id, position, content, rev, created_by, updated_by, created_at,
          updated_at, system_key, access, lang, folder)
        VALUES (COALESCE(${idFree ? item.page_id : null}::bigint, nextval(pg_get_serial_sequence('pages', 'id'))),
          ${slug}, ${item.title}, ${parentId}, ${item.position}, ${item.content}, ${item.rev},
          (SELECT id FROM users WHERE id = ${item.created_by}), (SELECT id FROM users WHERE id = ${item.updated_by}),
          ${item.created_at}, ${item.updated_at}, ${sysKey}, ${Math.min(2, Math.max(0, item.access))},
          ${item.lang === "de" || item.lang === "en" ? item.lang : null}, ${folder})
        RETURNING id`,
  );
  const pageId = r!.id;
  await syncIdentity("pages");
  // Original revision ids keep "recent changes" in its real order; if one was reused, take a new one.
  await run(
    sql`INSERT INTO page_revisions(id, page_id, rev, title, content, author_id, created_at, comment, restored_from)
        SELECT CASE WHEN src.orig_id IS NULL OR EXISTS (SELECT 1 FROM page_revisions x WHERE x.id = src.orig_id)
                 THEN nextval(pg_get_serial_sequence('page_revisions', 'id')) ELSE src.orig_id END,
          ${pageId}::bigint, src.rev, src.title, src.content,
          (SELECT id FROM users WHERE id = src.author_id), src.created_at, src.comment, src.restored_from
        FROM (${item.revisions}) AS src ORDER BY src.rev`,
  );
  await syncIdentity("page_revisions");
  // A page always has at least its current version in the history.
  await run(
    sql`INSERT INTO page_revisions(page_id, rev, title, content, author_id, created_at)
        SELECT ${pageId}::bigint, ${item.rev}::bigint, ${item.title}, ${item.content},
          (SELECT id FROM users WHERE id = ${item.updated_by}), ${item.updated_at}::bigint
        ON CONFLICT (page_id, rev) DO NOTHING`,
  );
  await saveLinks(pageId, item.content);
  if (item.versions) await reinsertVersions(pageId, item.versions, item.versionRevisions);
  for (const c of children) {
    if (!(await one(sql`SELECT 1 FROM pages WHERE id = ${c} AND parent_id IS NULL`))) continue;
    try {
      await assertParentOk(c, pageId, null);
      await run(sql`UPDATE pages SET parent_id = ${pageId} WHERE id = ${c} AND parent_id IS NULL`);
    } catch {
      /* too deep now, or would form a cycle: leave it where it is */
    }
  }
  return { page: (await getPageById(pageId))!, slugChanged: slug !== item.slug };
}

/**
 * Puts a page's language versions back with their histories (inside the caller's transaction).
 * Only languages other than the page's own; revision ids are kept where they are still free.
 */
async function reinsertVersions(pageId: number, versions: Sql, revisions?: Sql) {
  const own = await one<{ lang: string | null }>(sql`SELECT lang FROM pages WHERE id = ${pageId}`);
  const cfg = await getSettings();
  const original = own?.lang ?? cfg.language;
  // a version needs the page's language to be fixed (see saveVersion)
  const rows = await all<{ lang: string }>(
    sql`INSERT INTO page_translations(page_id, lang, title, content, rev, source_rev, created_by, updated_by,
          created_at, updated_at)
        SELECT ${pageId}::bigint, v.lang, v.title, v.content, v.rev, v.source_rev,
          (SELECT id FROM users WHERE id = v.created_by), (SELECT id FROM users WHERE id = v.updated_by),
          v.created_at, v.updated_at
        FROM (${versions}) AS v
        WHERE v.lang IN ('de', 'en') AND v.lang <> ${original}
          AND length(v.title) BETWEEN 1 AND 200 AND v.rev >= 1
        ON CONFLICT DO NOTHING RETURNING lang`,
  );
  if (!rows.length) return;
  if (!own?.lang) await run(sql`UPDATE pages SET lang = ${original} WHERE id = ${pageId}`);
  const langs = rows.map((r) => r.lang);
  if (revisions)
    await run(
      sql`INSERT INTO page_translation_revisions(id, page_id, lang, rev, title, content, author_id, created_at, comment,
            restored_from)
          SELECT CASE WHEN src.orig_id IS NULL
                   OR EXISTS (SELECT 1 FROM page_translation_revisions x WHERE x.id = src.orig_id)
                   OR EXISTS (SELECT 1 FROM page_revisions x WHERE x.id = src.orig_id)
                 THEN nextval(pg_get_serial_sequence('page_revisions', 'id')) ELSE src.orig_id END,
            ${pageId}::bigint, src.lang, src.rev, src.title, src.content,
            (SELECT id FROM users WHERE id = src.author_id), src.created_at, src.comment, src.restored_from
          FROM (${revisions}) AS src
          WHERE src.lang = ANY(${langs}::text[]) AND src.rev >= 1
          ORDER BY src.lang, src.rev
          ON CONFLICT DO NOTHING`,
    );
  await syncIdentity("page_revisions");
  // each version has at least its current state in its history
  await run(
    sql`INSERT INTO page_translation_revisions(page_id, lang, rev, title, content, author_id, created_at)
        SELECT page_id, lang, rev, title, content, updated_by, updated_at FROM page_translations
        WHERE page_id = ${pageId} AND lang = ANY(${langs}::text[])
        ON CONFLICT (page_id, lang, rev) DO NOTHING`,
  );
  await reindexVersions(pageId);
}

/**
 * Where a deleted page's text can still sit in the database files: the trash itself, and the
 * page's old rows (page, versions, links, search index) that died when it went to the trash.
 */
const PAGE_TABLES: WipeTable[] = [
  "trash",
  "trash_revisions",
  "trash_translations",
  "trash_translation_revisions",
  "pages",
  "page_revisions",
  "page_translations",
  "page_translation_revisions",
  "search_idx_tr",
  "page_links",
  "search_idx",
  "search_dirty",
];

/** Removes for good — from the database files too, not just marked as deleted — with its pictures. */
export async function purgeTrashItem(id: number, level: Level): Promise<TrashItem | undefined> {
  const item = await one<TrashItem>(sql`DELETE FROM trash WHERE id = ${id} AND access <= ${level} RETURNING *`);
  if (item) await gone([item.folder]);
  return item;
}

/** Empties the trash of everything someone at `level` can see in it. */
export async function emptyTrash(level: Level): Promise<number> {
  const rows = await all<{ folder: string | null }>(sql`DELETE FROM trash WHERE access <= ${level} RETURNING folder`);
  if (rows.length) await gone(rows.map((r) => r.folder));
  return rows.length;
}

/** Called by the hourly retention job. */
export async function purgeOldTrash(days = TRASH_DAYS): Promise<number> {
  const rows = await all<{ folder: string | null }>(
    sql`DELETE FROM trash WHERE deleted_at < ${now() - days * 86400} RETURNING folder`,
  );
  if (rows.length) await gone(rows.map((r) => r.folder));
  return rows.length;
}

/** After pages left the trash for good: their picture folders go too (files and entries). */
async function gone(folders: (string | null)[]) {
  await wipe(PAGE_TABLES);
  await deleteFolders(folders.filter((f): f is string => !!f));
}
