import { cache } from "react";
import { all, sql } from "./db";
import type { Lang } from "./i18n";
import { SYSTEM_PAGES } from "./seed";
import { getSettings } from "./settings";
import { getVersion, originalLang, versionLangs, versionTitles, type VersionInfo } from "./translation";

/** builtin: an unedited built-in page in the reader's language; translation: a language version's title (shownPage has the text). */
export type LocalVersion =
  { title: string; content: string; kind: "builtin" } | { title: string; content: null; kind: "translation" };

/**
 * The built-in pages (welcome, Markdown guide) that nobody has edited, in the reader's language:
 * slug → title and text. A page counts as unedited while its title and text are exactly one of
 * the shipped versions, whichever language is stored; it then comes in every language and has no
 * language versions of its own. Edited pages are shown as written. Once per request.
 */
export const localVersions = cache(async (lang: Lang): Promise<Map<string, LocalVersion>> => {
  const rows = await all<{ slug: string; title: string; content: string; system_key: string }>(
    sql`SELECT slug, title, content, system_key FROM pages WHERE system_key IS NOT NULL`,
  );
  const out = new Map<string, LocalVersion>();
  for (const r of rows) {
    const sp = Object.hasOwn(SYSTEM_PAGES, r.system_key) ? SYSTEM_PAGES[r.system_key] : undefined;
    if (!sp) continue;
    const target = sp.versions[lang];
    const pristine = Object.values(sp.versions).some((v) => v.title === r.title && v.content === r.content);
    if (pristine) out.set(r.slug, { ...target, kind: "builtin" });
  }
  // language versions in the reader's language: their titles, for menus and lists
  for (const [slug, title] of await versionTitles(lang))
    if (!out.has(slug)) out.set(slug, { title, content: null, kind: "translation" });
  return out;
});

/**
 * A page as the reader sees it: an unedited built-in page in their language, the page's version in
 * their language if it has one, or the page as written. `show` asks for one language explicitly
 * (only downloads: on screen, the reader's language decides).
 */
export async function shownPage<
  T extends { id: number; slug: string; title: string; content: string; rev: number; lang?: string | null },
>(
  page: T,
  lang: Lang,
  opts: { show?: Lang } = {},
): Promise<{
  page: T;
  /** the version shown (null: the original or a built-in page) */
  version: VersionInfo | null;
  builtin: boolean;
  /** the original's language */
  original: Lang;
  /** the languages the page has versions in */
  versions: Lang[];
}> {
  const local = await localVersions(lang);
  const v = local.get(page.slug);
  const original = originalLang(page, await getSettings());
  if (v?.kind === "builtin")
    return {
      page: { ...page, title: v.title, content: v.content },
      version: null,
      builtin: true,
      original,
      versions: [],
    };
  const versions = await versionLangs(page);
  const want = opts.show ?? lang;
  const version = want === original ? null : await getVersion(page, want);
  if (!version) return { page, version: null, builtin: false, original, versions };
  return {
    page: { ...page, title: version.title, content: version.content },
    version,
    builtin: false,
    original,
    versions,
  };
}

/** Same item with the title in the reader's language (unedited built-in pages and translations). */
export function localTitle<T extends { slug: string; title: string }>(item: T, local: Map<string, LocalVersion>): T {
  const v = local.get(item.slug);
  return v ? { ...item, title: v.title } : item;
}

/** Same page with title and text in the reader's language (only for unedited built-in pages). */
export function localPage<T extends { slug: string; title: string; content: string }>(
  page: T,
  local: Map<string, LocalVersion>,
): T {
  const v = local.get(page.slug);
  return v?.kind === "builtin" ? { ...page, title: v.title, content: v.content } : page;
}

type Node = { slug: string; title: string; children: Node[] };
/** The page tree with titles in the reader's language. */
export function localTree<T extends Node>(nodes: T[], local: Map<string, LocalVersion>): T[] {
  if (local.size === 0) return nodes;
  return nodes.map((n) => ({ ...localTitle(n, local), children: localTree(n.children as T[], local) }));
}
