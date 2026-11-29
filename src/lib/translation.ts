import { all, one, run, sql, tx, now, wipe } from "./db";
import { getSettings, type Settings } from "./settings";
import { deeplKey, deeplTranslate, deeplUsage, fitsRequest, keyKind, type DeeplKind } from "./deepl";
import { build, plainFromXml, plainXml, segment } from "./md-translate";
import { effectiveAccess, levelOf, type Level } from "./access";
import { getVisiblePage } from "./pages";
import { publish } from "./events";
import { fold, markdownToPlain } from "./search";
import { HttpError, SLUG_RE } from "./validate";
import { LIMITS } from "./config";
import type { Lang } from "./i18n";

/*
 * Language versions of pages.
 *
 *  - A page is written in one language (pages.lang; not set: the wiki's default language). That is
 *    its original, with the address, the place in the tree, the visibility and the history.
 *  - Editors can add a version in each other interface language. A version is a document of its
 *    own: its own title and text, its own history, saved, restored and deleted like a page. Readers
 *    whose language is that one see it instead of the original; everyone else sees the original.
 *  - Nothing is translated on its own. Editors write a version themselves, start from a copy of
 *    the original, or ask DeepL for a draft, which they check before saving. Only that request
 *    sends anything to DeepL, and only for pages up to the visibility the owner allows (with a
 *    free key, where DeepL may use the texts to improve its services: only pages everyone who can
 *    read the wiki sees).
 *  - When the original changes after a version was saved, the version says so, until it is saved
 *    again.
 */

export const UI_LANGS: readonly Lang[] = ["de", "en"];
export const isUiLang = (l: unknown): l is Lang => l === "de" || l === "en";

/** The language a page is written in (pages without one: the wiki's default language). */
export const originalLang = (page: { lang?: string | null }, cfg: Pick<Settings, "language">): Lang =>
  isUiLang(page.lang) ? page.lang : cfg.language;

/** The most private level whose pages may be sent to DeepL: with a free key only public pages. */
export const sendLevel = (cfg: Settings, kind: DeeplKind | null): Level =>
  (kind === "free" ? 0 : Math.min(2, Math.max(0, cfg.translation_max_access))) as Level;

/** For the API: the page (if this person may see it) and a version's language, or "not found". */
export async function versionTarget(params: { slug: string; lang: string }, user: Parameters<typeof levelOf>[0]) {
  if (!SLUG_RE.test(params.slug) || params.slug.length > 80 || !isUiLang(params.lang))
    throw new HttpError(404, "Page not found.");
  const page = await getVisiblePage(params.slug, levelOf(user));
  if (!page) throw new HttpError(404, "Page not found.");
  return { page, lang: params.lang };
}

/* ------------------------------------------------------------- reading */

export type VersionInfo = {
  lang: Lang;
  /** the original's language */
  original: Lang;
  title: string;
  content: string;
  rev: number;
  /** the original's version this one was last saved against */
  sourceRev: number;
  /** the original was changed after this version was last saved */
  outdated: boolean;
  createdBy: number | null;
  updatedBy: string | null;
  updatedAt: number;
};

type VersionRow = {
  lang: Lang;
  title: string;
  content: string;
  rev: number;
  source_rev: number;
  created_by: number | null;
  updated_by: number | null;
  updated_at: number;
  editor: string | null;
};

/** The version of a page in `lang` (null: there is none, or `lang` is the original's language). */
export async function getVersion(
  page: { id: number; rev: number; lang?: string | null },
  lang: Lang,
): Promise<VersionInfo | null> {
  const original = originalLang(page, await getSettings());
  if (lang === original) return null;
  const r = await one<VersionRow>(
    sql`SELECT t.lang, t.title, t.content, t.rev, t.source_rev, t.created_by, t.updated_by, t.updated_at,
          u.username AS editor
        FROM page_translations t LEFT JOIN users u ON u.id = t.updated_by
        WHERE t.page_id = ${page.id} AND t.lang = ${lang}`,
  );
  if (!r) return null;
  return {
    lang,
    original,
    title: r.title,
    content: r.content,
    rev: r.rev,
    sourceRev: r.source_rev,
    outdated: r.source_rev < page.rev,
    createdBy: r.created_by,
    updatedBy: r.editor,
    updatedAt: r.updated_at,
  };
}

/** The languages a page has versions in (never its own). */
export async function versionLangs(page: { id: number; lang?: string | null }): Promise<Lang[]> {
  const original = originalLang(page, await getSettings());
  const rows = await all<{ lang: Lang }>(
    sql`SELECT lang FROM page_translations WHERE page_id = ${page.id} ORDER BY lang`,
  );
  return rows.map((r) => r.lang).filter((l) => l !== original);
}

/** Titles of all versions in `lang` that readers in `lang` see (for menus and lists): slug → title. */
export async function versionTitles(lang: Lang): Promise<Map<string, string>> {
  const cfg = await getSettings();
  const rows = await all<{ slug: string; title: string }>(
    sql`SELECT p.slug, t.title FROM page_translations t JOIN pages p ON p.id = t.page_id
        WHERE t.lang = ${lang} AND COALESCE(p.lang, ${cfg.language}) <> ${lang}`,
  );
  return new Map(rows.map((r) => [r.slug, r.title]));
}

/* ------------------------------------------------------------- search */

async function indexVersion(pageId: number, lang: Lang, title: string, content: string) {
  const plain = markdownToPlain(content).slice(0, 600_000);
  await run(
    sql`INSERT INTO search_idx_tr(page_id, lang, title, body, plain)
        VALUES (${pageId}, ${lang}, ${fold(title)}, ${fold(plain)}, ${plain})
        ON CONFLICT (page_id, lang) DO UPDATE SET title = excluded.title, body = excluded.body, plain = excluded.plain`,
  );
}

/** Indexes one page's versions again (after it came back from the trash or a backup). */
export async function reindexVersions(pageId: number) {
  for (const r of await all<{ lang: Lang; title: string; content: string }>(
    sql`SELECT lang, title, content FROM page_translations WHERE page_id = ${pageId}`,
  ))
    await indexVersion(pageId, r.lang, r.title, r.content);
}

/** Rebuilds the search index of all versions (after a full restore: it isn't in a backup). */
export async function reindexTranslations() {
  await run(sql`DELETE FROM search_idx_tr`);
  let after: [number, string] = [0, ""];
  for (;;) {
    const rows = await all<{ page_id: number; lang: Lang; title: string; content: string }>(
      sql`SELECT page_id, lang, title, content FROM page_translations
          WHERE (page_id, lang) > (${after[0]}, ${after[1]}) ORDER BY page_id, lang LIMIT 100`,
    );
    if (!rows.length) return;
    for (const r of rows) await indexVersion(r.page_id, r.lang, r.title, r.content);
    const last = rows[rows.length - 1];
    after = [last.page_id, last.lang];
  }
}

/* ------------------------------------------------------------ writing */

/**
 * Saves a language version (creates it with `expectedRev` 0). Every save is a new version in its
 * history. The page's language is fixed at the first version: from then on, the wiki's default
 * language changing doesn't turn the version into the original's language.
 */
export async function saveVersion(input: {
  pageId: number;
  lang: Lang;
  title: string;
  content: string;
  /** the version's revision the editor started from (0: a new version) */
  expectedRev: number;
  userId: number;
  comment?: string | null;
  restoredFrom?: number | null;
}): Promise<{ rev: number; slug: string }> {
  const content = input.content.replace(/\r\n?/g, "\n");
  if (Buffer.byteLength(content) > LIMITS.pageBytes) throw new HttpError(413, "This page is too large.");
  const cfg = await getSettings();
  const t = now();
  const res = await tx(async () => {
    const p = await one<{ id: number; slug: string; rev: number; lang: string | null }>(
      sql`SELECT id, slug, rev, lang FROM pages WHERE id = ${input.pageId} FOR UPDATE`,
    );
    if (!p) throw new HttpError(404, "Page not found.");
    const original = originalLang(p, cfg);
    if (input.lang === original) throw new HttpError(400, "This page is written in this language.");
    if (!p.lang) await run(sql`UPDATE pages SET lang = ${original} WHERE id = ${p.id}`);
    const cur = await one<{ rev: number }>(
      sql`SELECT rev FROM page_translations WHERE page_id = ${p.id} AND lang = ${input.lang} FOR UPDATE`,
    );
    if ((cur?.rev ?? 0) !== input.expectedRev)
      throw new HttpError(
        409,
        cur
          ? "Someone else saved this version while you were editing. Copy your changes, reload, and merge them."
          : "This version was deleted meanwhile. Copy your text and reload.",
      );
    const rev = (cur?.rev ?? 0) + 1;
    if (cur)
      await run(
        sql`UPDATE page_translations SET title = ${input.title}, content = ${content}, rev = ${rev},
              source_rev = ${p.rev}, updated_by = ${input.userId}, updated_at = ${t}
            WHERE page_id = ${p.id} AND lang = ${input.lang}`,
      );
    else
      await run(
        sql`INSERT INTO page_translations(page_id, lang, title, content, rev, source_rev, created_by, updated_by,
              created_at, updated_at)
            VALUES (${p.id}, ${input.lang}, ${input.title}, ${content}, 1, ${p.rev}, ${input.userId}, ${input.userId},
              ${t}, ${t})`,
      );
    await run(
      sql`INSERT INTO page_translation_revisions(page_id, lang, rev, title, content, author_id, created_at, comment,
            restored_from)
          VALUES (${p.id}, ${input.lang}, ${rev}, ${input.title}, ${content}, ${input.userId}, ${t},
            ${input.comment || null}, ${input.restoredFrom ?? null})`,
    );
    await indexVersion(p.id, input.lang, input.title, content);
    return { rev, slug: p.slug };
  });
  publish({ type: "page.translated", slug: res.slug, access: await effectiveAccess(input.pageId) });
  return res;
}

/** Deletes a language version with its history, for good (the original stays as it is). */
export async function deleteVersion(pageId: number, lang: Lang, slug: string) {
  const n = await run(sql`DELETE FROM page_translations WHERE page_id = ${pageId} AND lang = ${lang}`);
  if (!n) throw new HttpError(404, "There is no version in this language.");
  await wipe(["page_translations", "page_translation_revisions", "search_idx_tr"]);
  publish({ type: "page.translated", slug, access: await effectiveAccess(pageId) });
}

/** A page can't be written in a language it has a version in (that version must go first). */
export async function assertLangFree(pageId: number, lang: Lang) {
  if (await one(sql`SELECT 1 FROM page_translations WHERE page_id = ${pageId} AND lang = ${lang}`))
    throw new HttpError(
      409,
      "This page has a version in that language. Delete that version first, or keep the language.",
      "lang",
    );
}

/** Sets the language a page is written in. A version in that language must be deleted first. */
export async function setPageLang(pageId: number, lang: Lang) {
  await tx(async () => {
    await run(sql`SELECT 1 FROM pages WHERE id = ${pageId} FOR UPDATE`);
    await assertLangFree(pageId, lang);
    await run(sql`UPDATE pages SET lang = ${lang} WHERE id = ${pageId}`);
  });
}

/** The `lang` of a page from a request: undefined = not given. */
export function pageLangOf(v: unknown): Lang | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (isUiLang(v)) return v;
  throw new HttpError(400, "Invalid language.", "lang");
}

/* ------------------------------------------------------------ history */

export type VersionRevisionRow = {
  rev: number;
  title: string;
  created_at: number;
  author: string | null;
  comment: string | null;
  restored_from: number | null;
  len: number;
};

export const listVersionRevisions = (pageId: number, lang: Lang, before?: number, limit = 100) =>
  all<VersionRevisionRow>(
    sql`SELECT r.rev, r.title, r.created_at, r.comment, r.restored_from, length(r.content) AS len,
          u.username AS author
        FROM page_translation_revisions r LEFT JOIN users u ON u.id = r.author_id
        WHERE r.page_id = ${pageId} AND r.lang = ${lang} AND r.rev < ${before ?? Number.MAX_SAFE_INTEGER}
        ORDER BY r.rev DESC LIMIT ${limit}`,
  );

export const versionRevisionCount = async (pageId: number, lang: Lang) =>
  (
    await one<{ n: number }>(
      sql`SELECT COUNT(*) AS n FROM page_translation_revisions WHERE page_id = ${pageId} AND lang = ${lang}`,
    )
  )?.n ?? 0;

export const getVersionRevision = (pageId: number, lang: Lang, rev: number) =>
  one<{
    rev: number;
    title: string;
    content: string;
    created_at: number;
    comment: string | null;
    restored_from: number | null;
  }>(
    sql`SELECT rev, title, content, created_at, comment, restored_from FROM page_translation_revisions
        WHERE page_id = ${pageId} AND lang = ${lang} AND rev = ${rev}`,
  );

/** Puts an older state of a version back as a new state on top (like restoring a page version). */
export async function restoreVersionRevision(
  page: { id: number; rev: number; lang?: string | null },
  lang: Lang,
  rev: number,
  input: { expectedRev: number; userId: number },
) {
  const cur = await getVersion(page, lang);
  if (!cur) throw new HttpError(404, "There is no version in this language.");
  const old = await getVersionRevision(page.id, lang, rev);
  if (!old) throw new HttpError(404, "This version doesn’t exist.");
  if (old.title === cur.title && old.content === cur.content)
    throw new HttpError(409, "This version is identical to the current one.");
  return saveVersion({
    pageId: page.id,
    lang,
    title: old.title,
    content: old.content,
    expectedRev: input.expectedRev,
    userId: input.userId,
    restoredFrom: rev,
  });
}

/* ------------------------------------------------------------ DeepL */

/** Whether an editor may have DeepL draft a version of this page, and if not, why. */
export async function deeplAvailable(pageId: number): Promise<"ok" | "no-key" | "private"> {
  const key = await deeplKey();
  if (!key) return "no-key";
  const level = sendLevel(await getSettings(), keyKind(key));
  return (await effectiveAccess(pageId)) <= level ? "ok" : "private";
}

/**
 * A draft of a version by DeepL: the original's title and text, translated paragraph by paragraph
 * (only words are sent; links, code, pictures stay as placeholders). Nothing is saved: the editor
 * checks the draft and saves it, or not. Paragraphs DeepL can't be trusted with stay in the original.
 */
export async function deeplDraft(
  page: { id: number; title: string; content: string; lang?: string | null },
  lang: Lang,
): Promise<{ title: string; content: string; untranslated: number }> {
  const cfg = await getSettings();
  const key = await deeplKey();
  if (!key) throw new HttpError(400, "DeepL isn’t set up. The owner can add a key in the settings.");
  if ((await effectiveAccess(page.id)) > sendLevel(cfg, keyKind(key)))
    throw new HttpError(403, "This page is too private to be sent to DeepL.");
  const source = originalLang(page, cfg);
  if (source === lang) throw new HttpError(400, "This page is written in this language.");
  const seg = segment(page.content);
  const titleXml = plainXml(page.title);
  // a paragraph too long for one request stays in the original (counted as untranslated)
  const units = seg.units.filter((u) => u.translatable && fitsRequest(u.xml));
  const r = await deeplTranslate(key, [titleXml, ...units.map((u) => u.xml)], {
    source,
    target: lang,
    context: page.title,
  });
  const translated = new Map<number, string>();
  units.forEach((u, i) => translated.set(u.id, r.texts[i + 1]));
  const built = build(seg, translated);
  const title = (plainFromXml(r.texts[0]) ?? page.title).trim().slice(0, LIMITS.titleChars) || page.title;
  return { title, content: built.markdown, untranslated: built.untranslated };
}

/** For the settings: is DeepL set up, what may be sent, how much of the month is used. */
export async function deeplStatus(withUsage: boolean) {
  const cfg = await getSettings();
  const key = await deeplKey();
  const kind = key ? keyKind(key) : null;
  let usage: { used: number; limit: number } | null = null;
  let error: string | null = null;
  if (withUsage && key)
    try {
      usage = await deeplUsage(key);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  const versions = (await one<{ n: number }>(sql`SELECT COUNT(*)::int AS n FROM page_translations`))?.n ?? 0;
  return {
    keySet: !!key,
    keyKind: kind,
    maxAccess: cfg.translation_max_access,
    sendLevel: sendLevel(cfg, kind),
    usage,
    error,
    versions,
    publicRead: cfg.public_read,
  };
}
