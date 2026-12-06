import { waitForDrain } from "./stream-util";
import {
  createWriteStream,
  mkdirSync,
  openSync,
  readSync,
  closeSync,
  rmSync,
  writeFileSync,
  renameSync,
  readFileSync,
  statSync,
  existsSync,
  readdirSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { Unzip, UnzipInflate, UnzipPassThrough, Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { all, one, run, sql, tx, now } from "./db";
import { BASE_URL, LIMITS as APP } from "./config";
import { pageHtml, siteIndexHtml } from "./html-export";
import type { Lang } from "./i18n";
import { getTree, getVisiblePage, createPage, saveLinks, updatePage, type TreeNode } from "./pages";
import { renderMarkdown } from "./markdown";
import { hiddenPages, type Level } from "./access";
import {
  adoptSharedMedia,
  LIMITS as MEDIA,
  locateMedia,
  MEDIA_DIR,
  privateMedia,
  sniff,
  stripImage,
  type MediaRow,
} from "./media";
import { HttpError, slugify } from "./validate";
import { decodeHtml, HTML_LIMITS, htmlToMarkdown } from "./html-import";

/* ============================================================ front matter */

export { parseFrontMatter, toMarkdownFile } from "./frontmatter";
import { parseFrontMatter, toMarkdownFile } from "./frontmatter";

const cleanTitle = (s: string) =>
  s
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, APP.titleChars);
const firstHeading = (md: string) => /^#\s+(.+)$/m.exec(md)?.[1]?.trim() ?? null;
const prettify = (seg: string) => {
  const s = seg
    .replace(/\.(md|markdown|html?)$/i, "")
    .replace(/[-_]+/g, " ")
    .trim();
  return s ? s[0].toUpperCase() + s.slice(1) : "Untitled";
};

/* ================================================================ export */

/**
 * Folder layout: leaf pages are `slug.md`, pages with children are `slug/index.md`; media in `_media/`.
 * The HTML export has the same layout with `.html` (and a table of contents in `index.html`, so a
 * top-level page called "index" goes to `index/index.html`).
 */
function exportPaths(nodes: TreeNode[], ext: "md" | "html" = "md", prefix = ""): { id: number; path: string }[] {
  return nodes.flatMap((n) =>
    n.children.length || (ext === "html" && !prefix && n.slug === "index")
      ? [{ id: n.id, path: `${prefix}${n.slug}/index.${ext}` }, ...exportPaths(n.children, ext, `${prefix}${n.slug}/`)]
      : [{ id: n.id, path: `${prefix}${n.slug}.${ext}` }],
  );
}

/**
 * Streams the whole wiki as a ZIP — every page someone at `level` may see. Pull-based, so memory
 * stays flat no matter how big the media folder is. Private pages carry their level in the front
 * matter; files that only pages beyond the level show are left out.
 */
export function exportWikiZip(
  level: Level,
  format: "md" | "html" = "md",
  html?: { lang: Lang; siteName: string },
): ReadableStream<Uint8Array> {
  let pullWaiter: (() => void) | null = null;
  let cancelled = false;
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>(
    {
      start(c) {
        ctrl = c;
      },
      pull() {
        pullWaiter?.();
        pullWaiter = null;
      },
      cancel() {
        cancelled = true;
        pullWaiter?.();
      },
    },
    { highWaterMark: 8 },
  );
  const drained = async () => {
    while (!cancelled && (ctrl.desiredSize ?? 1) <= 0)
      await new Promise<void>((r) => {
        pullWaiter = r;
      });
  };

  const zip = new Zip((err, chunk, final) => {
    if (cancelled) return;
    if (err) {
      ctrl.error(err);
      return;
    }
    ctrl.enqueue(chunk);
    if (final) ctrl.close();
  });
  const addText = (name: string, text: string) => {
    const f = new ZipDeflate(name, { level: 6 });
    zip.add(f);
    f.push(new TextEncoder().encode(text), true);
  };

  void (async () => {
    try {
      const tree = await getTree(level);
      const paths = exportPaths(tree, format);
      const pages = await all<{
        id: number;
        slug: string;
        title: string;
        content: string;
        access: number;
        rev: number;
        updated_at: number;
      }>(sql`SELECT id, slug, title, content, access, rev, updated_at FROM pages`);
      const byId = new Map(pages.map((p) => [p.id, p]));
      // the files the person may see (a private page's pictures only with the page; no unsaved page's)
      const priv = await privateMedia(level);
      const media = (
        await all<Pick<MediaRow, "name" | "original_name" | "mime" | "folder">>(
          sql`SELECT name, original_name, mime, folder FROM media ORDER BY id`,
        )
      ).filter((m) => !priv.has(m.name));
      addText(
        "fundus.json",
        JSON.stringify(
          {
            format: format === "html" ? "fundus-export-html" : "fundus-export",
            version: 1,
            exported_at: new Date().toISOString(),
            pages: paths.map((p) => ({ path: p.path, slug: byId.get(p.id)!.slug, title: byId.get(p.id)!.title })),
            media: media.map((m) => ({ name: m.name, original_name: m.original_name, mime: m.mime })),
          },
          null,
          2,
        ),
      );
      const pathOf = new Map(paths.map((p) => [byId.get(p.id)!.slug, p.path]));
      const pathById = new Map(paths.map((p) => [p.id, p.path]));
      const nodeById = new Map<number, { node: TreeNode; up: TreeNode[] }>();
      const index = (ns: TreeNode[], up: TreeNode[]) => {
        for (const n of ns) {
          nodeById.set(n.id, { node: n, up });
          index(n.children, [...up, n]);
        }
      };
      index(tree, []);
      if (format === "html") {
        type Toc = { title: string; path: string; children: Toc[] };
        const toc = (ns: TreeNode[]): Toc[] =>
          ns.map((n) => ({ title: byId.get(n.id)!.title, path: pathById.get(n.id)!, children: toc(n.children) }));
        addText("index.html", siteIndexHtml(toc(tree), { ...html!, exportedAt: now() }));
      }
      for (const p of paths) {
        if (cancelled) return;
        const page = byId.get(p.id)!;
        if (format === "md") addText(p.path, toMarkdownFile(page.title, page.content, page.access));
        else {
          const where = nodeById.get(p.id)!;
          addText(
            p.path,
            pageHtml(page, {
              ...html!,
              pageUrl: `${BASE_URL}/w/${page.slug}`,
              access: page.access,
              mode: {
                kind: "site",
                self: p.path,
                pathOf: (slug) => pathOf.get(slug) ?? null,
                crumbs: where.up.map((u) => ({ title: byId.get(u.id)!.title, path: pathById.get(u.id)! })),
                children: where.node.children.map((c) => ({ title: byId.get(c.id)!.title, path: pathById.get(c.id)! })),
              },
            }),
          );
        }
        await drained();
      }
      for (const m of media) {
        const file = locateMedia(m);
        if (!file) continue;
        const entry = new ZipPassThrough(`_media/${m.name}`); // images/videos are already compressed
        zip.add(entry);
        const fh = await open(file, "r");
        try {
          const buf = Buffer.alloc(256 * 1024);
          for (;;) {
            if (cancelled) return;
            const { bytesRead } = await fh.read(buf, 0, buf.length, null);
            entry.push(new Uint8Array(buf.subarray(0, bytesRead)), bytesRead === 0);
            if (bytesRead === 0) break;
            await drained();
          }
        } finally {
          await fh.close();
        }
      }
      zip.end();
    } catch (e) {
      if (!cancelled) ctrl.error(e);
    }
  })();
  return stream;
}

/* ================================================================ import */

export const IMPORT_LIMITS = {
  upload: (Number.parseInt(process.env.WIKI_MAX_IMPORT_MB || "", 10) || 1024) * 1024 * 1024,
  entries: 5000,
  markdownTotal: 100 * 1024 * 1024,
  uncompressedTotal: 4 * 1024 * 1024 * 1024,
};
export type Conflict = "skip" | "overwrite" | "copy";
export type PlanItem = {
  /** stable id of the page inside this archive (folder path without extension) */
  key: string;
  path: string;
  title: string;
  slug: string;
  /** chapter title, for display */
  parent: string | null;
  /** chapter inside the archive, or null (top level or an existing page, see parentPage) */
  parentKey: string | null;
  /** an existing wiki page the page goes under */
  parentPage: number | null;
  action: "create" | "overwrite" | "skip" | "copy";
  /** a page with this address exists already (its level, 1 = top) */
  exists: boolean;
  existingDepth: number | null;
};

/**
 * How the person arranged the preview: every page of the archive exactly once, in the order
 * wanted. parent = null (top level), the key of another page in the archive, or "page:<id>" for
 * an existing wiki page. include = false leaves the page out (its sub-pages move up a level).
 */
export type LayoutItem = { key: string; parent: string | null; title?: string; include: boolean };
export type ImportResult = {
  pages: PlanItem[];
  media: number;
  mediaReused: number;
  warnings: string[];
  created: number;
  updated: number;
  skipped: number;
  /** pages left out in the arrangement */
  excluded: number;
};

const IMPORT_DIR = () => path.join(/* turbopackIgnore: true */ MEDIA_DIR(), ".import");

/* ------------------------------------------------------------ staged uploads */

/**
 * A previewed upload waits here so the import can be applied with the arrangement made in the
 * preview, without sending the file again. Bound to the person who uploaded it, one per person,
 * gone after an hour, after it was imported, or when the server restarts. Kept on globalThis so
 * every route of the server sees the same list.
 */
type Staged = { userId: number; file: string; name: string; expires: number };
const STAGE_TTL_MS = 60 * 60 * 1000;
const gs = globalThis as unknown as { __wikiStaged?: Map<string, Staged>; __wikiStagedSwept?: boolean };
const stagedMap = () => (gs.__wikiStaged ??= new Map());
const STAGE_TOKEN = /^[A-Za-z0-9_-]{32}$/;

function sweepStaged() {
  const m = stagedMap();
  for (const [t, v] of m) if (v.expires < Date.now()) dropStaged(t);
  if (!gs.__wikiStagedSwept) {
    // leftovers of an earlier run of the server can never be applied: remove them
    gs.__wikiStagedSwept = true;
    const known = new Set([...m.values()].map((v) => path.basename(v.file)));
    try {
      for (const f of readdirSync(IMPORT_DIR()))
        if (f.startsWith("staged-") && !known.has(f))
          rmSync(path.join(/* turbopackIgnore: true */ IMPORT_DIR(), f), { force: true });
    } catch {
      /* no folder yet */
    }
  }
}

/** Keeps an uploaded file for applying later; returns the token. The person's older preview is dropped. */
export function stageUpload(file: string, userId: number, name: string): string {
  sweepStaged();
  const m = stagedMap();
  for (const [t, v] of m) if (v.userId === userId) dropStaged(t);
  const token = randomBytes(24).toString("base64url");
  const dest = path.join(/* turbopackIgnore: true */ IMPORT_DIR(), `staged-${randomBytes(12).toString("hex")}`);
  renameSync(file, dest);
  m.set(token, { userId, file: dest, name, expires: Date.now() + STAGE_TTL_MS });
  return token;
}

/** The staged file for this token — only for the person who uploaded it. */
export function stagedUpload(token: unknown, userId: number): { file: string; name: string } {
  sweepStaged();
  const v = typeof token === "string" && STAGE_TOKEN.test(token) ? stagedMap().get(token) : undefined;
  if (!v || v.userId !== userId || !existsSync(v.file))
    throw new HttpError(410, "This preview has expired. Check the file again.");
  return { file: v.file, name: v.name };
}

export function dropStaged(token: string) {
  const m = stagedMap();
  const v = m.get(token);
  if (!v) return;
  m.delete(token);
  rmSync(v.file, { force: true });
}

/** Streams the request body into a temp file with a hard cap. */
export async function receiveUpload(
  body: ReadableStream<Uint8Array>,
  declared: number,
  opts: { cap?: number; dir?: string } = {},
): Promise<string> {
  const cap = opts.cap ?? IMPORT_LIMITS.upload;
  const dir = opts.dir ?? IMPORT_DIR();
  if (declared > cap) throw new HttpError(413, "This file is too large.");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(/* turbopackIgnore: true */ dir, `upload-${randomBytes(9).toString("hex")}`);
  const out = createWriteStream(file, { mode: 0o600 });
  let failed: Error | null = null;
  out.on("error", (e) => {
    failed = e;
  });
  const reader = body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > cap) throw new HttpError(413, "This file is too large.");
      if (failed) throw new HttpError(500, "Something went wrong on the server.");
      if (!out.write(value)) await waitForDrain(out);
    }
    await new Promise<void>((res, rej) => out.end((e?: Error | null) => (e ? rej(e) : res())));
    if (size === 0) throw new HttpError(400, "Empty request.");
    return file;
  } catch (e) {
    try {
      await reader.cancel();
    } catch {
      /* ignore */
    }
    out.destroy();
    rmSync(file, { force: true });
    throw e;
  }
}

type Kind = "md" | "html" | "media";
type Entry = { path: string; kind: Kind; data?: Buffer; tmp?: string; size: number };
const MEDIA_FILE = /\.(png|jpe?g|gif|webp|mp4|webm|ogv|mov)$/i;
const TEXT_KIND = (k: Kind) => k === "md" || k === "html";

/** Archive paths are only ever *names* here — nothing is written to disk under them, so zip-slip can't happen. */
function normalizeEntry(raw: string): { path: string; kind: Kind } | { skip: string } {
  const p = raw.replace(/\\/g, "/").replace(/^\.\//, "");
  if (/[\u0000-\u001f\u007f]/.test(p) || p.length > 400) return { skip: "invalid name" };
  if (p.endsWith("/") || p === "fundus.json") return { skip: "folder" }; // folders and our own manifest: silently ignored
  const segs = p.split("/");
  if (segs.some((s) => s === "" || s === "." || s === "..") || p.startsWith("/")) return { skip: "unsafe path" };
  if (segs.some((s) => s.startsWith(".") || s === "__MACOSX")) return { skip: "hidden file" };
  if (
    segs[0] === "_media" &&
    segs.length === 2 &&
    /^[\w.-]{1,120}\.(png|jpe?g|gif|webp|mp4|webm|ogv|mov)$/i.test(segs[1])
  )
    return { path: p, kind: "media" };
  if (/\.(md|markdown)$/i.test(p)) return { path: p, kind: "md" };
  if (/\.html?$/i.test(p)) return { path: p, kind: "html" };
  // pictures and videos elsewhere in the archive (a saved web page's "_files" folder, another
  // wiki's export): used where an HTML page of the archive shows them
  if (MEDIA_FILE.test(p)) return { path: p, kind: "media" };
  return { skip: "unsupported file type" };
}

/** Decompresses a ZIP with every limit enforced *while* inflating (zip bombs stop at the cap, not after). */
async function readZip(file: string, wantMedia: boolean, warnings: string[]): Promise<Entry[]> {
  mkdirSync(IMPORT_DIR(), { recursive: true, mode: 0o700 });
  const entries: Entry[] = [];
  let count = 0,
    total = 0,
    mdTotal = 0,
    fatal: Error | null = null;
  const pending = new Set<Promise<void>>();
  // every temporary file made, so none is left behind when an entry or the whole archive fails
  const made: { tmp: string; ws: ReturnType<typeof createWriteStream> }[] = [];
  const discard = (m: { tmp: string; ws: ReturnType<typeof createWriteStream> }) => {
    const rm = () => rmSync(m.tmp, { force: true });
    if (m.ws.closed) rm();
    else {
      m.ws.once("close", rm);
      m.ws.destroy();
    }
  };
  const unzip = new Unzip((f) => {
    if (fatal) return;
    if (++count > IMPORT_LIMITS.entries) {
      fatal = new HttpError(413, "The archive has too many files.");
      return;
    }
    const n = normalizeEntry(f.name);
    if ("skip" in n) {
      if (n.skip !== "folder" && n.skip !== "hidden file") warnings.push(`${f.name.slice(0, 120)}: ${n.skip}`);
      return;
    }
    const cap =
      n.kind === "md"
        ? APP.pageBytes
        : n.kind === "html"
          ? HTML_LIMITS.file
          : /\.(png|jpe?g|gif|webp)$/i.test(n.path)
            ? MEDIA.image
            : MEDIA.video;
    const e: Entry = { path: n.path, kind: n.kind, size: 0 };
    const chunks: Buffer[] = [];
    let ws: ReturnType<typeof createWriteStream> | null = null;
    if (n.kind === "media") {
      if (!wantMedia) {
        e.size = -1;
      } else {
        e.tmp = path.join(/* turbopackIgnore: true */ IMPORT_DIR(), `m-${randomBytes(9).toString("hex")}`);
        ws = createWriteStream(e.tmp, { mode: 0o600 });
        ws.on("error", () => {
          /* reported via size check below */
        });
        made.push({ tmp: e.tmp, ws });
      }
    }
    let over = false;
    let settle = () => {};
    const drop = () => {
      if (ws && e.tmp) discard({ tmp: e.tmp, ws });
    };
    const done = new Promise<void>((resolve) => {
      settle = resolve;
      f.ondata = (err, data, final) => {
        if (err) {
          warnings.push(`${n.path}: ${err.message}`);
          over = true;
          drop();
          resolve();
          return;
        }
        if (over) return;
        e.size += data.length;
        total += data.length;
        if (TEXT_KIND(n.kind)) mdTotal += data.length;
        if (total > IMPORT_LIMITS.uncompressedTotal || mdTotal > IMPORT_LIMITS.markdownTotal) {
          fatal = new HttpError(413, "The archive unpacks to more data than allowed.");
          over = true;
          f.terminate();
          drop();
          resolve();
          return;
        }
        if (e.size > cap) {
          warnings.push(`${n.path}: too large, skipped`);
          over = true;
          f.terminate();
          drop();
          resolve();
          return;
        }
        if (TEXT_KIND(n.kind)) chunks.push(Buffer.from(data));
        else ws?.write(data);
        if (final) {
          if (TEXT_KIND(n.kind)) {
            e.data = Buffer.concat(chunks);
            entries.push(e);
            resolve();
          } else if (ws)
            ws.end(() => {
              entries.push(e);
              resolve();
            });
          else {
            entries.push(e);
            resolve();
          }
        }
      };
    });
    pending.add(done);
    try {
      f.start();
    } catch (err) {
      // e.g. a compression method other than deflate: the entry never delivers data, so it
      // must count as finished here (else the import would wait for it forever)
      warnings.push(`${n.path}: ${(err as Error).message.slice(0, 120)}`);
      over = true;
      drop();
      settle();
    }
  });
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);

  const fd = openSync(file, "r");
  try {
    try {
      await pushAll(fd);
    } catch (err) {
      for (const m of made) discard(m);
      throw err;
    }
  } finally {
    closeSync(fd);
  }
  await Promise.all(pending);
  if (fatal) {
    for (const m of made) discard(m);
    throw fatal;
  }
  return entries;

  async function pushAll(fd: number) {
    const buf = Buffer.alloc(256 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      try {
        unzip.push(new Uint8Array(buf.subarray(0, n)), n === 0);
      } catch (err) {
        throw new HttpError(400, `This archive can’t be read: ${(err as Error).message.slice(0, 120)}`);
      }
      if (fatal) throw fatal;
      if (n === 0) break;
      await new Promise((r) => setImmediate(r)); // stay responsive for other requests
    }
  }
}

function decodeText(b: Buffer, name: string, warnings: string[]): string | null {
  if (b.includes(0)) {
    warnings.push(`${name}: not a text file, skipped`);
    return null;
  }
  const s = new TextDecoder("utf-8", { fatal: false }).decode(b);
  if (s.includes("�")) warnings.push(`${name}: contained invalid UTF-8 characters (replaced)`);
  return s;
}

/** A page of the archive while the import is planned. */
type Node = {
  key: string;
  title: string;
  slug: string;
  content: string;
  parentKey: string | null;
  parentPage: number | null;
  depth: number;
  path: string;
  /** private page (from the front matter "access:"), capped at the importer's level when applied */
  access: Level;
};

const LAYOUT_BAD = "The arrangement doesn’t match the file. Check the file again.";

/**
 * Checks the arrangement the person made in the preview and turns it into the creation order
 * (parents before their sub-pages, siblings in the chosen order). Everything coming from the
 * browser is checked: every page exactly once, chapters only pages of this archive or existing
 * wiki pages, no loops, the nesting limit kept. Pages left out hand their sub-pages to their
 * own chapter. Pages that are kept as they are (an existing page, "skip") stay where they are
 * in the wiki, so their depth there counts.
 */
async function arrange(
  nodes: Map<string, Node>,
  layout: unknown,
  actionOf: Map<string, PlanItem["action"]>,
  existsFor: Map<string, boolean>,
  existing: Map<string, { id: number; depth: number }>,
  hidden: Set<number>,
): Promise<{ ordered: Node[]; pageTitles: Map<number, string> }> {
  if (!Array.isArray(layout) || layout.length !== nodes.size) throw new HttpError(400, LAYOUT_BAD);
  type It = { node: Node; parentKey: string | null; parentPage: number | null; include: boolean; index: number };
  const items = new Map<string, It>();
  layout.forEach((raw: unknown, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, LAYOUT_BAD);
    const { key, parent, title, include } = raw as Record<string, unknown>;
    if (typeof key !== "string" || !nodes.has(key) || items.has(key) || typeof include !== "boolean")
      throw new HttpError(400, LAYOUT_BAD);
    let parentKey: string | null = null;
    let parentPage: number | null = null;
    if (parent === null) {
      /* top level */
    } else if (typeof parent === "string" && /^page:[1-9]\d{0,15}$/.test(parent)) {
      parentPage = Number(parent.slice(5));
      if (!Number.isSafeInteger(parentPage)) throw new HttpError(400, LAYOUT_BAD);
    } else if (typeof parent === "string" && parent !== key && nodes.has(parent)) parentKey = parent;
    else throw new HttpError(400, LAYOUT_BAD);
    const node = nodes.get(key)!;
    if (title !== undefined) {
      if (typeof title !== "string" || title.length > 1000) throw new HttpError(400, LAYOUT_BAD);
      const t = cleanTitle(title);
      if (t) node.title = t;
    }
    items.set(key, { node, parentKey, parentPage, include, index });
  });

  // no loops: following the chapters upwards must end at the top or at an existing page
  for (const it of items.values()) {
    const seen = new Set<string>([it.node.key]);
    for (let k = it.parentKey; k; k = items.get(k)!.parentKey) {
      if (seen.has(k)) throw new HttpError(400, "A page can’t be moved inside itself.");
      seen.add(k);
    }
  }
  // left-out chapters hand their sub-pages up
  for (const it of items.values()) {
    while (it.parentKey && !items.get(it.parentKey)!.include) {
      const up = items.get(it.parentKey)!;
      it.parentKey = up.parentKey;
      it.parentPage = up.parentPage;
    }
    if (it.parentKey) it.parentPage = null;
  }
  const kept = [...items.values()].filter((it) => it.include);

  // existing pages used as chapters must exist; their level decides how deep the import may go
  const pageIds = [...new Set(kept.map((it) => it.parentPage).filter((x): x is number => x !== null))];
  const pages = new Map<number, { title: string; depth: number }>();
  if (pageIds.length) {
    for (const r of await all<{ id: number; title: string; depth: number }>(
      sql`WITH RECURSIVE up(id, cur, d) AS (
            SELECT id, parent_id, 1 FROM pages WHERE id = ANY(${pageIds}::bigint[])
            UNION ALL SELECT up.id, p.parent_id, up.d + 1 FROM up JOIN pages p ON p.id = up.cur WHERE up.d < 50
          )
          SELECT p.id, p.title, MAX(up.d) AS depth FROM up JOIN pages p ON p.id = up.id GROUP BY p.id, p.title`,
    ))
      pages.set(r.id, { title: r.title, depth: r.depth });
    if (pageIds.some((id) => !pages.has(id) || hidden.has(id)))
      throw new HttpError(400, "The selected chapter does not exist.", "parentId");
  }
  const depth = new Map<string, number>();
  const depthOfItem = (it: It): number => {
    const known = depth.get(it.node.key);
    if (known !== undefined) return known;
    const stays = actionOf.get(it.node.key) === "skip" && existsFor.get(it.node.key);
    const d = stays
      ? existing.get(it.node.slug)!.depth
      : (it.parentPage ? pages.get(it.parentPage)!.depth : it.parentKey ? depthOfItem(items.get(it.parentKey)!) : 0) +
        1;
    depth.set(it.node.key, d);
    return d;
  };
  for (const it of kept)
    if (depthOfItem(it) > APP.maxPageDepth)
      throw new HttpError(400, `Chapters can be nested ${APP.maxPageDepth} levels deep at most.`, "parentId");

  // creation order: depth-first from the top, siblings as arranged
  const kids = new Map<string | null, It[]>();
  for (const it of kept) {
    const p = it.parentKey;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p)!.push(it);
  }
  for (const list of kids.values()) list.sort((a, b) => a.index - b.index);
  const ordered: Node[] = [];
  const walk = (p: string | null) => {
    for (const it of kids.get(p) ?? []) {
      it.node.parentKey = it.parentKey;
      it.node.parentPage = it.parentPage;
      ordered.push(it.node);
      walk(it.node.key);
    }
  };
  walk(null);
  return { ordered, pageTitles: new Map([...pages].map(([id, v]) => [id, v.title])) };
}

/**
 * Imports a ZIP (wiki export or any folder of .md files) or a single .md file.
 * `apply=false` only plans and reports; nothing is written.
 */
export async function importArchive(
  file: string,
  opts: { apply: boolean; conflict: Conflict; userId: number; level: Level; singleName?: string; layout?: unknown },
): Promise<ImportResult> {
  const warnings: string[] = [];
  const head = Buffer.alloc(4);
  const fd = openSync(file, "r");
  readSync(fd, head, 0, 4, 0);
  closeSync(fd);
  const isZip = head.readUInt32LE(0) === 0x04034b50 || head.readUInt32LE(0) === 0x06054b50;
  let entries: Entry[];
  if (isZip) entries = await readZip(file, opts.apply, warnings);
  else {
    const name = (opts.singleName || "import.md").replace(/[^\w.\- ]/g, "").slice(0, 120) || "import.md";
    const html = /\.html?$/i.test(name);
    if (statSync(file).size > (html ? HTML_LIMITS.file : APP.pageBytes))
      throw new HttpError(413, html ? "This file is too large." : "This page is too large.");
    entries = [
      {
        path: html || /\.(md|markdown)$/i.test(name) ? name : `${name}.md`,
        kind: html ? "html" : "md",
        data: readFileSync(file),
        size: 0,
      },
    ];
  }
  const tmpFiles = entries.map((e) => e.tmp).filter(Boolean) as string[];
  try {
    return await plan(entries, opts, warnings, tmpFiles);
  } finally {
    for (const t of tmpFiles) rmSync(t, { force: true });
  }
}

async function plan(
  entries: Entry[],
  opts: { apply: boolean; conflict: Conflict; userId: number; level: Level; layout?: unknown },
  warnings: string[],
  tmpFiles: string[],
): Promise<ImportResult> {
  // ---- pages: folder structure -> hierarchy
  const nodes = new Map<string, Node>();
  const textPaths = new Set(entries.filter((x) => TEXT_KIND(x.kind)).map((x) => x.path));
  // folders with an index file of their own; elsewhere a README is the folder's page (as on GitHub)
  const hasIndex = new Set(
    [...textPaths].filter((p) => /(^|\/)index\.(md|markdown|html?)$/i.test(p)).map((p) => path.posix.dirname(p)),
  );
  const keyOf = (p: string) => {
    let s = p.replace(/\.(md|markdown|html?)$/i, "");
    if (/(^|\/)readme$/i.test(s) && !hasIndex.has(path.posix.dirname(p))) s = s.replace(/readme$/i, "index");
    return s.endsWith("/index") ? s.slice(0, -6) : s === "index" ? "" : s;
  };
  // Links between the archive's pages are written as placeholders while reading (the pages'
  // addresses are only certain once they exist) and filled in after they are created.
  const linkNonce = randomBytes(6).toString("hex");
  const linkKeys: string[] = [];
  const pageLink = (p: string) => {
    const key = keyOf(p) || "home";
    let i = linkKeys.indexOf(key);
    if (i < 0) i = linkKeys.push(key) - 1;
    return `/w/fdpage-${linkNonce}-${i}`;
  };
  /** Markdown files' relative links and pictures, rewritten once every page is read (see below). */
  const mdKeys = new Set<string>();
  // media of the archive by path → the name pages refer to it by: "_media/x.png" keeps "x.png" (a
  // re-import into the same wiki reuses the file), other files get a fresh name when a page uses them
  const mediaRef = new Map<string, string>();
  for (const e of entries)
    if (e.kind === "media" && e.path.startsWith("_media/") && e.path.split("/").length === 2)
      mediaRef.set(e.path, e.path.slice(7));
  const mediaPaths = new Set(entries.filter((x) => x.kind === "media").map((x) => x.path));
  /** Inline pictures of HTML files (written to temp files while applying). */
  const inlineMedia: Entry[] = [];

  for (const e of entries.filter((x) => TEXT_KIND(x.kind)).sort((a, b) => a.path.localeCompare(b.path))) {
    let text: string | null;
    if (e.kind === "html")
      try {
        text = decodeHtml(e.data!);
      } catch {
        warnings.push(`${e.path}: not a text file, skipped`);
        continue;
      }
    else text = decodeText(e.data!, e.path, warnings);
    if (text === null) continue;
    await new Promise((r) => setImmediate(r)); // long archives: other requests get their turn
    const key = keyOf(e.path);
    let title: string | null, body: string, access: Level;
    if (e.kind === "html") {
      const dir = path.posix.dirname(e.path);
      // a relative address inside the archive: another page of it, or one of its pictures/videos
      const resolve = (ref: string, kind: "link" | "media"): string | null => {
        const m = /^([^?#]*)(?:\?[^#]*)?(#[\w:.-]{1,120})?$/.exec(ref);
        if (!m || !m[1] || /^[a-z][a-z0-9+.-]*:/i.test(m[1])) return null;
        let p: string;
        try {
          p = path.posix.normalize(path.posix.join(dir, decodeURIComponent(m[1])));
        } catch {
          return null;
        }
        if (p.startsWith("../") || p === ".." || p.startsWith("/")) return null;
        if (mediaPaths.has(p)) {
          let ref = mediaRef.get(p);
          if (!ref) {
            const ext = MEDIA_FILE.exec(p)![1].toLowerCase().replace("jpeg", "jpg");
            ref = `arc${mediaRef.size}x${randomBytes(6).toString("hex")}.${ext}`;
            mediaRef.set(p, ref);
          }
          return `/media/${ref}`;
        }
        if (kind === "link" && textPaths.has(p)) return `${pageLink(p)}${m[2] ?? ""}`;
        return null;
      };
      let r: ReturnType<typeof htmlToMarkdown>;
      try {
        r = htmlToMarkdown(text, { resolve });
      } catch (err) {
        const complex = err instanceof HttpError && /complex/.test(err.message);
        const large = err instanceof HttpError && err.status === 413 && !complex;
        warnings.push(
          `${e.path}: ${large ? "too large, skipped" : complex ? "too complex, skipped" : "not a text file, skipped"}`,
        );
        continue;
      }
      if (r.isIndex) continue; // the table of contents of an HTML export
      for (const w of r.warnings) warnings.push(`${e.path}: ${w}`);
      for (const [name, img] of r.images) {
        const ref = `_inline/${name}`;
        mediaRef.set(ref, name);
        const entry: Entry = { path: ref, kind: "media", size: img.data.length };
        if (opts.apply) {
          mkdirSync(IMPORT_DIR(), { recursive: true, mode: 0o700 });
          entry.tmp = path.join(/* turbopackIgnore: true */ IMPORT_DIR(), `m-${randomBytes(9).toString("hex")}`);
          writeFileSync(entry.tmp, img.data, { mode: 0o600 });
          tmpFiles.push(entry.tmp);
        }
        inlineMedia.push(entry);
      }
      title = r.title;
      body = r.markdown;
      access = r.access === "owner" ? 2 : r.access === "admins" ? 1 : 0;
      if (Buffer.byteLength(body) > APP.pageBytes) {
        warnings.push(`${e.path}: too large, skipped`);
        continue;
      }
    } else {
      const fm = parseFrontMatter(text);
      title = fm.title ?? firstHeading(fm.body);
      body = fm.body;
      access = fm.access === "owner" ? 2 : fm.access === "admins" ? 1 : 0;
    }
    if (key === "") {
      warnings.push(`${e.path}: a root index page was imported as “Home”`);
    }
    if (e.kind !== "html") mdKeys.add(key || "home");
    const seg = key.split("/").pop() || "home";
    nodes.set(key || "home", {
      key: key || "home",
      title: cleanTitle(title ?? prettify(seg)) || "Untitled",
      slug: slugify(seg),
      content: body,
      parentKey: null,
      parentPage: null,
      depth: 0,
      path: e.path,
      access,
    });
  }
  // Markdown files: relative links to other files of the archive become links to their pages, with
  // GitHub-style anchors (#some-heading) turned into this wiki's heading ids; pictures and videos
  // next to them come along like uploads.
  const anchorsOf = new Map<string, Map<string, string>>();
  const anchors = (key: string) => {
    let m = anchorsOf.get(key);
    if (!m) {
      m = new Map();
      const n = nodes.get(key);
      if (n) {
        const seen = new Map<string, number>();
        for (const h of renderMarkdown(n.content).toc) {
          const base = githubSlug(h.text);
          const k = seen.has(base) ? `${base}-${seen.get(base)}` : base;
          seen.set(base, (seen.get(base) ?? 0) + 1);
          if (!m.has(k)) m.set(k, h.id);
        }
      }
      anchorsOf.set(key, m);
    }
    return m;
  };
  const anchorFor = (key: string, frag: string) => {
    let f: string;
    try {
      f = decodeURIComponent(frag);
    } catch {
      f = frag;
    }
    if (/^h-/.test(f) || f.startsWith("fn")) return `#${f}`; // already this wiki's
    return `#${anchors(key).get(f.toLowerCase()) ?? headingId(f)}`;
  };
  for (const key of mdKeys) {
    const n = nodes.get(key)!;
    const dir = path.posix.dirname(n.path);
    n.content = rewriteMarkdownLinks(n.content, (dest, image) => {
      const m = /^([^?#]*)(?:\?[^#]*)?(?:#(.{1,200}))?$/.exec(dest);
      if (!m || /^[a-z][a-z0-9+.-]*:/i.test(dest) || dest.startsWith("/") || dest.startsWith("//")) return null;
      if (!m[1]) return m[2] && !image ? anchorFor(key, m[2]) : null; // an anchor on the same page
      let p: string;
      try {
        p = path.posix.normalize(path.posix.join(dir, decodeURIComponent(m[1])));
      } catch {
        return null;
      }
      if (p.startsWith("../") || p === ".." || p.startsWith("/")) return null;
      if (mediaPaths.has(p)) {
        let ref = mediaRef.get(p);
        if (!ref) {
          const ext = MEDIA_FILE.exec(p)![1].toLowerCase().replace("jpeg", "jpg");
          ref = `arc${mediaRef.size}x${randomBytes(6).toString("hex")}.${ext}`;
          mediaRef.set(p, ref);
        }
        return `/media/${ref}`;
      }
      if (!image && textPaths.has(p)) return `${pageLink(p)}${m[2] ? anchorFor(keyOf(p) || "home", m[2]) : ""}`;
      return null;
    });
  }
  // folders without an index page become empty chapter pages
  for (const n of [...nodes.values()]) {
    const segs = n.key.split("/");
    for (let i = 1; i < segs.length; i++) {
      const k = segs.slice(0, i).join("/");
      if (!nodes.has(k))
        nodes.set(k, {
          key: k,
          title: prettify(segs[i - 1]),
          slug: slugify(segs[i - 1]),
          content: "",
          parentKey: null,
          parentPage: null,
          depth: 0,
          path: `${k}/`,
          access: 0,
        });
    }
  }
  for (const n of nodes.values()) {
    const segs = n.key.split("/");
    n.depth = segs.length;
    let parent: string | null = segs.length > 1 ? segs.slice(0, -1).join("/") : null;
    // the wiki nests at most LIMITS.maxPageDepth levels: deeper pages hang under the deepest allowed ancestor
    while (parent && parent.split("/").length >= APP.maxPageDepth) parent = parent.split("/").slice(0, -1).join("/");
    if (parent !== (segs.length > 1 ? segs.slice(0, -1).join("/") : null))
      warnings.push(`${n.path}: nested too deeply, placed under “${nodes.get(parent!)?.title}”`);
    n.parentKey = parent;
  }
  const defaultOrder = [...nodes.values()].sort(
    (a, b) => a.key.split("/").length - b.key.split("/").length || a.key.localeCompare(b.key),
  );
  if (defaultOrder.length > 2000) throw new HttpError(413, "The archive has too many files.");

  // ---- existing pages with the same address, and what happens to them
  const hiddenForImport = await hiddenPages(opts.level);
  const existing = new Map(
    (
      await all<{ slug: string; id: number; title: string; depth: number }>(
        sql`WITH RECURSIVE up(id, cur, d) AS (
              SELECT id, parent_id, 1 FROM pages WHERE slug = ANY(${defaultOrder.map((n) => n.slug)}::text[])
              UNION ALL SELECT up.id, p.parent_id, up.d + 1 FROM up JOIN pages p ON p.id = up.cur WHERE up.d < 50
            )
            SELECT p.slug, p.id, p.title, MAX(up.d) AS depth FROM up JOIN pages p ON p.id = up.id
            GROUP BY p.slug, p.id, p.title`,
      )
    )
      // pages the importer may not see don't exist for them: such a file becomes a new page
      .filter((r) => !hiddenForImport.has(r.id))
      .map((r) => [r.slug, r]),
  );
  const claimed = new Set<string>(); // a slug used twice inside the archive must not "conflict" with itself
  const actionOf = new Map<string, PlanItem["action"]>();
  const existsFor = new Map<string, boolean>();
  for (const n of defaultOrder) {
    const ex = !claimed.has(n.slug) && existing.has(n.slug);
    claimed.add(n.slug);
    existsFor.set(n.key, ex);
    actionOf.set(
      n.key,
      !ex ? "create" : opts.conflict === "overwrite" ? "overwrite" : opts.conflict === "copy" ? "copy" : "skip",
    );
  }

  // ---- the order and chapters: the archive's folders, or how the person arranged them
  const arranged =
    opts.layout === undefined
      ? null
      : await arrange(nodes, opts.layout, actionOf, existsFor, existing, hiddenForImport);
  const ordered = arranged ? arranged.ordered : defaultOrder;
  const parentPageTitle = arranged?.pageTitles ?? new Map<number, string>();

  // ---- media: reuse identical names (re-import into the same wiki), otherwise store through the upload pipeline
  // _media/ files always (an export of a wiki), other files only where a page uses them
  const mediaEntries = [...entries.filter((e) => e.kind === "media" && mediaRef.has(e.path)), ...inlineMedia];
  const rename = new Map<string, string>();
  let mediaReused = 0;
  const stored: string[] = [];
  const planItems: PlanItem[] = ordered.map((n) => ({
    key: n.key,
    path: n.path,
    title: n.title,
    slug: n.slug,
    parent: n.parentKey
      ? nodes.get(n.parentKey)!.title
      : n.parentPage
        ? (parentPageTitle.get(n.parentPage) ?? null)
        : null,
    parentKey: n.parentKey,
    parentPage: n.parentPage,
    action: actionOf.get(n.key)!,
    exists: existsFor.get(n.key)!,
    existingDepth: existsFor.get(n.key) ? (existing.get(n.slug)?.depth ?? null) : null,
  }));
  const result: ImportResult = {
    pages: planItems,
    media: mediaEntries.length,
    mediaReused: 0,
    warnings,
    created: 0,
    updated: 0,
    skipped: planItems.filter((p) => p.action === "skip").length,
    excluded: nodes.size - ordered.length,
  };
  if (!opts.apply) return result;

  try {
    for (const e of mediaEntries) {
      const oldName = mediaRef.get(e.path)!;
      if (e.path.startsWith("_media/") && (await one(sql`SELECT 1 FROM media WHERE name = ${oldName}`))) {
        rename.set(oldName, oldName);
        mediaReused++;
        continue;
      }
      const buf = readFileSync(e.tmp!);
      const type = sniff(buf.subarray(0, 64));
      if (!type) {
        warnings.push(`${e.path}: not a supported image or video, skipped`);
        continue;
      }
      let data: Buffer;
      try {
        data = type.kind === "image" ? stripImage(buf, type.ext) : buf;
      } catch {
        warnings.push(`${e.path}: damaged file, skipped`);
        continue;
      }
      const name = `${randomBytes(16).toString("base64url")}.${type.ext}`;
      const dest = path.join(/* turbopackIgnore: true */ MEDIA_DIR(), name);
      writeFileSync(`${dest}.part`, data, { mode: 0o600 });
      renameSync(`${dest}.part`, dest);
      stored.push(dest);
      await run(
        sql`INSERT INTO media(name, mime, kind, size, original_name, created_by, created_at)
            VALUES (${name}, ${type.mime}, ${type.kind}, ${data.length}, ${oldName.slice(0, 120)}, ${opts.userId}, ${now()})`,
      );
      rename.set(oldName, name);
    }
    result.mediaReused = mediaReused;
    const fix = (md: string) =>
      md.replace(/\/media\/([\w.-]{1,120}?\.(?:png|jpe?g|gif|webp|mp4|webm|ogv|mov))(?![\w.-])/gi, (m, n: string) =>
        rename.has(n) ? `/media/${rename.get(n)}` : m,
      );

    // ---- pages, all-or-nothing
    await tx(async () => {
      const idByKey = new Map<string, number>();
      const slugByKey = new Map<string, string>();
      const written: number[] = [];
      result.created = result.updated = 0; // a retried transaction starts counting again
      for (let i = 0; i < ordered.length; i++) {
        const n = ordered[i];
        const item = planItems[i];
        const parentId = n.parentPage ?? (n.parentKey ? (idByKey.get(n.parentKey) ?? null) : null);
        const existing =
          item.action === "create" || item.action === "copy" ? undefined : await getVisiblePage(n.slug, opts.level);
        if (item.action === "skip" && existing) {
          idByKey.set(n.key, existing.id);
          slugByKey.set(n.key, existing.slug);
          continue;
        }
        if (item.action === "overwrite" && existing) {
          const p = await updatePage(existing.slug, {
            title: n.title,
            content: fix(n.content),
            parentId: parentId === existing.id ? existing.parent_id : parentId,
            expectedRev: existing.rev,
            userId: opts.userId,
            level: opts.level,
          });
          idByKey.set(n.key, p.id);
          slugByKey.set(n.key, p.slug);
          written.push(p.id);
          result.updated++;
          continue;
        }
        const p = await createPage({
          title: n.title,
          content: fix(n.content),
          parentId,
          userId: opts.userId,
          level: opts.level,
          access: n.access,
          slug: n.slug,
        });
        item.slug = p.slug;
        idByKey.set(n.key, p.id);
        slugByKey.set(n.key, p.slug);
        written.push(p.id);
        result.created++;
      }
      // the links between the imported pages, now that their addresses are known (a page left out
      // of the import: the address it would have had)
      if (linkKeys.length) {
        const token = new RegExp(`/w/fdpage-${linkNonce}-(\\d+)`, "g");
        const resolve = (md: string) =>
          md.replace(token, (_m, i: string) => {
            const key = linkKeys[Number(i)];
            return `/w/${slugByKey.get(key) ?? slugify(key.split("/").pop() || "home")}`;
          });
        for (const id of written) {
          const p = await one<{ content: string; rev: number }>(sql`SELECT content, rev FROM pages WHERE id = ${id}`);
          if (!p || !p.content.includes(`/w/fdpage-${linkNonce}-`)) continue;
          const content = resolve(p.content);
          // the version just written, not a new one: the import is one change
          await run(sql`UPDATE pages SET content = ${content} WHERE id = ${id}`);
          await run(sql`UPDATE page_revisions SET content = ${content} WHERE page_id = ${id} AND rev = ${p.rev}`);
          await saveLinks(id, content);
        }
      }
    });
    // the files go into the folder of the page that shows them (those several pages show stay shared)
    await adoptSharedMedia().catch((e: unknown) =>
      console.error("[import] picture folders:", e instanceof Error ? e.message : e),
    );
    return result;
  } catch (e) {
    // roll back stored media too, so a failed import leaves nothing behind
    for (const f of stored) {
      rmSync(f, { force: true });
      await run(sql`DELETE FROM media WHERE name = ${path.basename(f)}`);
    }
    throw e;
  }
}

/** The anchor GitHub (and most Markdown tools) give a heading: lower case, punctuation dropped. */
export const githubSlug = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");

/** This wiki's id for a heading (as the renderer makes it), from an anchor that wasn't found. */
const headingId = (s: string) =>
  "h-" +
  (s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "section");

/**
 * Rewrites the destinations of Markdown links and pictures (inline `[text](dest)`, `![alt](dest)`
 * and reference definitions `[label]: dest`), leaving code alone: fenced blocks, indented code
 * after a blank line, and inline code spans. `fn` returns the new destination, or null to keep it.
 */
export function rewriteMarkdownLinks(md: string, fn: (dest: string, image: boolean) => string | null): string {
  const INLINE =
    /(!?)\[((?:\\.|[^\]\\\n])*)\]\(([ \t]*)(<[^>\n]*>|[^\s()<>]+(?:\([^\s()]*\)[^\s()<>]*)*)((?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*)\)/g;
  const swap = (dest: string, image: boolean) => {
    const angle = dest.startsWith("<") && dest.endsWith(">");
    const inner = angle ? dest.slice(1, -1) : dest;
    const next = fn(inner, image);
    return next === null ? dest : angle ? `<${next}>` : next;
  };
  const inline = (text: string) => {
    // a link that starts inside an inline code span is code; a link whose text has code is a link
    const code: [number, number][] = [];
    for (const m of text.matchAll(/(`+)[^`]*?(?:`(?!\1)[^`]*?)*\1(?!`)/g)) code.push([m.index, m.index + m[0].length]);
    return text.replace(
      INLINE,
      (whole, bang: string, label: string, pre: string, dest: string, rest: string, at: number) =>
        code.some(([a, b]) => at >= a && at < b)
          ? whole
          : `${bang}[${label}](${pre}${swap(dest, bang === "!")}${rest})`,
    );
  };
  const out: string[] = [];
  let fence: string | null = null;
  let prevBlank = true;
  let indented = false; // inside indented code (it begins after a blank line, blank lines don't end it)
  for (const line of md.split("\n")) {
    const blank = !line.trim();
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && /^ {0,3}[`~]+\s*$/.test(line)) fence = null;
      out.push(line);
    } else if (!blank && (prevBlank || indented) && /^( {4}|\t)/.test(line)) {
      indented = true;
      out.push(line);
    } else if (f) {
      indented = false;
      fence = f[1];
      out.push(line);
    } else {
      if (!blank) indented = false;
      const ref = /^( {0,3}\[(?:\\.|[^\]\\])+\]:[ \t]*)(<[^>\n]*>|\S+)(.*)$/.exec(line);
      out.push(ref ? `${ref[1]}${swap(ref[2], false)}${ref[3]}` : inline(line));
    }
    prevBlank = blank;
  }
  return out.join("\n");
}
