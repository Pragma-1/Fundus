import { randomBytes, randomUUID } from "node:crypto";
import { waitForDrain } from "./stream-util";
import {
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./config";
import { all, one, run, sql, now, tx, wipe } from "./db";
import { HttpError } from "./validate";
import { effectiveAccess, hiddenPages, levelOf, type Level } from "./access";

export const MEDIA_DIR = () => path.join(/* turbopackIgnore: true */ DATA_DIR, "media");
/** A stored file's name: random, with the extension of its real type. */
const FILE_NAME = /^[A-Za-z0-9_-]{16,40}\.(?:png|jpg|gif|webp|mp4|webm|ogv|mov)$/;
const MB = 1024 * 1024;
const envMb = (k: string, d: number) => {
  const n = Number.parseInt(process.env[k] || "", 10);
  return Number.isFinite(n) && n > 0 ? n : d;
};
export const LIMITS = {
  image: 15 * MB,
  video: envMb("WIKI_MAX_VIDEO_MB", 200) * MB,
  quota: envMb("WIKI_MEDIA_QUOTA_MB", 10240) * MB,
};

type Kind = "image" | "video";
export type Sniffed = { mime: string; ext: string; kind: Kind };
export type MediaRow = {
  id: number;
  name: string;
  mime: string;
  kind: Kind;
  size: number;
  /** the picture's name as people see it (the uploaded file's name; can be renamed) */
  original_name: string | null;
  created_by: number | null;
  created_at: number;
  /** the page folder it belongs to; null: a file of the wiki itself (or shown by several older pages) */
  folder: string | null;
};

/* ---------------------------------------------------------------- folders */

/** A page's picture folder: a random id that never changes (not the slug, not the page id). */
export const FOLDER_RE = /^[0-9a-f]{32}$/;
export const newFolder = () => randomUUID().replace(/-/g, "");
const PAGES_DIR = () => path.join(/* turbopackIgnore: true */ MEDIA_DIR(), "pages");
const folderDir = (folder: string) => {
  if (!FOLDER_RE.test(folder)) throw new Error("bad folder");
  return path.join(/* turbopackIgnore: true */ PAGES_DIR(), folder);
};
/** Where a file belongs on disk: <media>/pages/<folder>/<name>, or <media>/<name> for the wiki's own. */
export function mediaPath(m: { name: string; folder: string | null }): string {
  if (!FILE_NAME.test(m.name)) throw new Error("bad media name");
  return m.folder
    ? path.join(/* turbopackIgnore: true */ folderDir(m.folder), m.name)
    : path.join(/* turbopackIgnore: true */ MEDIA_DIR(), m.name);
}
/**
 * Where a file is on disk right now, or null. A file that was just moved into its page's folder may
 * still lie in the old place after a crash (the hourly job finishes the move); both are looked at.
 */
export function locateMedia(m: { name: string; folder: string | null }): string | null {
  if (!FILE_NAME.test(m.name)) return null;
  const want = mediaPath(m);
  if (existsSync(want)) return want;
  const old = path.join(/* turbopackIgnore: true */ MEDIA_DIR(), m.name);
  return m.folder && existsSync(old) ? old : null;
}

/** Identifies a file by its first bytes. Only these types are ever accepted (no SVG: it can carry script). */
export function sniff(b: Buffer): Sniffed | null {
  const at = (o: number, s: string) => b.length >= o + s.length && b.toString("latin1", o, o + s.length) === s;
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return { mime: "image/png", ext: "png", kind: "image" };
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    return { mime: "image/jpeg", ext: "jpg", kind: "image" };
  if (at(0, "GIF87a") || at(0, "GIF89a")) return { mime: "image/gif", ext: "gif", kind: "image" };
  if (at(0, "RIFF") && at(8, "WEBP")) return { mime: "image/webp", ext: "webp", kind: "image" };
  if (at(4, "ftyp")) {
    const brand = b.toString("latin1", 8, 12);
    if (brand === "qt  ") return { mime: "video/quicktime", ext: "mov", kind: "video" };
    if (/^(isom|iso[2-9]|mp4[12]|avc1|M4V |M4VP|dash|mmp4|MSNV|f4v )$/.test(brand))
      return { mime: "video/mp4", ext: "mp4", kind: "video" };
    return null; // HEIC/AVIF and other ISO-BMFF types are not accepted
  }
  if (b.length >= 4 && b.readUInt32BE(0) === 0x1a45dfa3 && b.subarray(0, 64).includes(Buffer.from("webm")))
    return { mime: "video/webm", ext: "webm", kind: "video" };
  if (at(0, "OggS")) return { mime: "video/ogg", ext: "ogv", kind: "video" };
  return null;
}

const bad = (): never => {
  throw new HttpError(415, "This file is damaged or not a supported image.");
};

/* ---------------------------------------------------------------- metadata */

function exifOrientation(payload: Buffer): number | null {
  if (payload.length < 14 || payload.toString("latin1", 0, 6) !== "Exif\0\0") return null;
  const t = payload.subarray(6);
  const le = t.toString("latin1", 0, 2) === "II";
  if (!le && t.toString("latin1", 0, 2) !== "MM") return null;
  const u16 = (o: number) => (o + 2 <= t.length ? (le ? t.readUInt16LE(o) : t.readUInt16BE(o)) : -1);
  const u32 = (o: number) => (o + 4 <= t.length ? (le ? t.readUInt32LE(o) : t.readUInt32BE(o)) : -1);
  if (u16(2) !== 42) return null;
  const ifd = u32(4),
    count = u16(ifd);
  if (ifd < 8 || count < 0 || count > 500) return null;
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    if (u16(e) === 0x0112 && u16(e + 2) === 3) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** A minimal APP1 that carries nothing but the orientation, so phone photos aren't shown sideways. */
function orientationSegment(o: number): Buffer {
  const tiff = Buffer.from([
    0x49,
    0x49,
    0x2a,
    0x00,
    0x08,
    0,
    0,
    0,
    0x01,
    0x00,
    0x12,
    0x01,
    0x03,
    0x00,
    0x01,
    0,
    0,
    0,
    o,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  ]);
  const payload = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

/** JPEG: keep only what decoding needs (JFIF, ICC profile, Adobe colour info, tables, image data). */
export function stripJpeg(b: Buffer): Buffer {
  if (b[0] !== 0xff || b[1] !== 0xd8) bad();
  const kept: Buffer[] = [];
  let i = 2,
    orientation: number | null = null,
    app0: Buffer | null = null;
  for (;;) {
    if (i + 4 > b.length) bad();
    if (b[i] !== 0xff) bad();
    const m = b[i + 1];
    if (m === 0xff) {
      i++;
      continue;
    }
    if (m === 0xd9) bad(); // EOI before any image data
    if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) {
      kept.push(b.subarray(i, i + 2));
      i += 2;
      continue;
    }
    const len = b.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > b.length) bad();
    const seg = b.subarray(i, i + 2 + len),
      body = seg.subarray(4);
    if (m === 0xda) {
      // Entropy-coded data can't contain FF D9 (0xFF is always stuffed), so the first EOI ends the image.
      // Everything after it (MPF secondary images, vendor trailers with their own EXIF) is dropped.
      const eoi = b.indexOf(Buffer.from([0xff, 0xd9]), i + 2 + len);
      if (eoi < 0) bad();
      kept.push(b.subarray(i, eoi + 2));
      break;
    }
    if (m === 0xe1) {
      orientation = exifOrientation(body) ?? orientation;
    } else if (m === 0xe0 && !app0) app0 = seg;
    else if (m === 0xe2) {
      if (body.toString("latin1", 0, 12) === "ICC_PROFILE\0") kept.push(seg);
    } else if (m === 0xee)
      kept.push(seg); // Adobe: needed for CMYK/YCCK colour
    else if (m >= 0xe0 && m <= 0xef) {
      /* other APPn: metadata */
    } else if (m === 0xfe) {
      /* comment */
    } else kept.push(seg); // DQT, DHT, SOFn, DRI, …
    i += 2 + len;
  }
  return Buffer.concat([
    b.subarray(0, 2),
    ...(app0 ? [app0] : []),
    ...(orientation && orientation !== 1 ? [orientationSegment(orientation)] : []),
    ...kept,
  ]);
}

/** PNG: drop text, EXIF and timestamp chunks and anything after IEND. */
function stripPng(b: Buffer): Buffer {
  const out: Buffer[] = [b.subarray(0, 8)];
  let i = 8,
    sawEnd = false;
  while (i + 12 <= b.length) {
    const len = b.readUInt32BE(i),
      type = b.toString("latin1", i + 4, i + 8);
    if (len > b.length || i + 12 + len > b.length || !/^[A-Za-z]{4}$/.test(type)) bad();
    if (!["tEXt", "zTXt", "iTXt", "eXIf", "tIME"].includes(type)) out.push(b.subarray(i, i + 12 + len));
    i += 12 + len;
    if (type === "IEND") {
      sawEnd = true;
      break;
    }
  }
  if (!sawEnd) bad();
  return Buffer.concat(out);
}

/** WebP: drop EXIF/XMP chunks and clear their flags in VP8X. */
function stripWebp(b: Buffer): Buffer {
  const total = Math.min(b.readUInt32LE(4) + 8, b.length);
  const chunks: Buffer[] = [];
  let i = 12;
  while (i + 8 <= total) {
    const id = b.toString("latin1", i, i + 4),
      len = b.readUInt32LE(i + 4);
    const end = i + 8 + len + (len & 1);
    if (len > total || end > total + 1) bad();
    if (id !== "EXIF" && id !== "XMP ") {
      const c = Buffer.from(b.subarray(i, Math.min(end, total)));
      if (id === "VP8X" && c.length > 8) c[8] &= ~0x0c;
      chunks.push(c);
    }
    i = end;
  }
  if (!chunks.length) bad();
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(body.length + 4, 4);
  head.write("WEBP", 8, "latin1");
  return Buffer.concat([head, body]);
}

/** GIF: drop comment blocks and application blocks other than animation looping; stop at the trailer. */
function stripGif(b: Buffer): Buffer {
  if (b.length < 13) bad();
  let i = 13;
  if (b[10] & 0x80) i += 3 * 2 ** ((b[10] & 7) + 1);
  const out: Buffer[] = [b.subarray(0, i)];
  const subBlocks = (from: number) => {
    let j = from;
    while (j < b.length && b[j] !== 0) j += b[j] + 1;
    if (j >= b.length) bad();
    return j + 1;
  };
  for (;;) {
    if (i >= b.length) bad();
    const t = b[i];
    if (t === 0x3b) {
      out.push(Buffer.from([0x3b]));
      break;
    }
    if (t === 0x21) {
      const label = b[i + 1],
        end = subBlocks(i + 2);
      const app = label === 0xff ? b.toString("latin1", i + 3, i + 14) : "";
      if (label !== 0xfe && !(label === 0xff && !/^(NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(app)))
        out.push(b.subarray(i, end));
      i = end;
    } else if (t === 0x2c) {
      let j = i + 10;
      if (j > b.length) bad();
      if (b[i + 9] & 0x80) j += 3 * 2 ** ((b[i + 9] & 7) + 1);
      const end = subBlocks(j + 1);
      out.push(b.subarray(i, end));
      i = end;
    } else bad();
  }
  return Buffer.concat(out);
}

export function stripImage(b: Buffer, ext: string): Buffer {
  switch (ext) {
    case "jpg":
      return stripJpeg(b);
    case "png":
      return stripPng(b);
    case "webp":
      return stripWebp(b);
    case "gif":
      return stripGif(b);
    default:
      return bad();
  }
}

/* ------------------------------------------------------------------ store */

const usedBytes = async () => (await one<{ n: number }>(sql`SELECT COALESCE(SUM(size), 0) AS n FROM media`))?.n ?? 0;
const cleanName = (s: string | null) =>
  s
    ? s
        .normalize("NFKC")
        .replace(/[\u0000-\u001f\u007f<>"'`\\/]/g, "")
        .trim()
        .slice(0, 120) || null
    : null;

/** Streams an upload to disk with a hard size cap, identifies it, strips image metadata, then stores it. */
const running = { total: 0, perUser: new Map<number, number>() };

/** At most 2 uploads per person and 4 overall at the same time (disk and memory stay predictable). */
export async function storeUpload(
  stream: ReadableStream<Uint8Array>,
  declared: number,
  originalName: string | null,
  userId: number,
  /** the page folder it goes into (checked by the caller); null: a file of the wiki itself */
  folder: string | null = null,
): Promise<MediaRow> {
  const mine = running.perUser.get(userId) ?? 0;
  if (mine >= 2 || running.total >= 4)
    throw new HttpError(429, "Too many uploads at once. Wait for the current ones to finish.");
  running.total++;
  running.perUser.set(userId, mine + 1);
  try {
    return await storeUploadInner(stream, declared, originalName, userId, folder);
  } finally {
    running.total--;
    const n = (running.perUser.get(userId) ?? 1) - 1;
    if (n > 0) running.perUser.set(userId, n);
    else running.perUser.delete(userId);
  }
}

async function storeUploadInner(
  stream: ReadableStream<Uint8Array>,
  declared: number,
  originalName: string | null,
  userId: number,
  folder: string | null,
): Promise<MediaRow> {
  const dir = MEDIA_DIR();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (declared > LIMITS.video) throw new HttpError(413, "This file is too large.");
  if ((await usedBytes()) + Math.max(declared, 0) > LIMITS.quota)
    throw new HttpError(507, "The media storage is full. Ask an administrator to delete unused files.");
  const tmp = path.join(/* turbopackIgnore: true */ dir, `.upload-${randomBytes(9).toString("hex")}`);
  const out = createWriteStream(tmp, { mode: 0o600 });
  let writeError: Error | null = null;
  out.on("error", (e) => {
    writeError = e;
  }); // never leave a stream error unhandled (it would crash the process)
  const reader = stream.getReader();
  let size = 0,
    head = Buffer.alloc(0),
    type: Sniffed | null = null;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (!type) {
        head = Buffer.concat([head, value]);
        if (head.length >= 64 || size > 64) {
          type = sniff(head);
          if (!type)
            throw new HttpError(
              415,
              "Only PNG, JPEG, GIF and WebP images and MP4, WebM or Ogg videos can be uploaded.",
            );
        }
      }
      if (size > (type ? LIMITS[type.kind] : LIMITS.video)) throw new HttpError(413, "This file is too large.");
      if (writeError) throw new HttpError(500, "Something went wrong on the server.");
      if (!out.write(value)) await waitForDrain(out);
    }
    await new Promise<void>((res, rej) => out.end((e?: Error | null) => (e ? rej(e) : res())));
    type ??= sniff(head);
    if (!type || size === 0)
      throw new HttpError(415, "Only PNG, JPEG, GIF and WebP images and MP4, WebM or Ogg videos can be uploaded.");
    const name = `${randomBytes(16).toString("base64url")}.${type.ext}`;
    if (folder) mkdirSync(folderDir(folder), { recursive: true, mode: 0o700 });
    const final = mediaPath({ name, folder });
    if (type.kind === "image") {
      writeFileSync(final, stripImage(readFileSync(tmp), type.ext), { mode: 0o600 });
      rmSync(tmp, { force: true });
    } else renameSync(tmp, final);
    const stored = statSync(final).size;
    try {
      return (await one<MediaRow>(
        sql`INSERT INTO media(name, mime, kind, size, original_name, created_by, created_at, folder)
            VALUES (${name}, ${type.mime}, ${type.kind}, ${stored}, ${cleanName(originalName)}, ${userId}, ${now()},
                    ${folder})
            RETURNING *`,
      ))!;
    } catch (e) {
      rmSync(final, { force: true }); // no row, no file
      throw e;
    }
  } catch (e) {
    try {
      await reader.cancel();
    } catch {
      /* ignore */
    }
    out.destroy();
    rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * Stores a picture that arrived inside another file (an imported HTML page): same rules as an
 * upload — type by content (images only), size limit, quota, metadata stripped.
 */
export async function storeImageBuffer(
  buf: Buffer,
  originalName: string | null,
  userId: number,
  folder: string | null = null,
): Promise<MediaRow> {
  const type = sniff(buf.subarray(0, 64));
  if (!type || type.kind !== "image")
    throw new HttpError(415, "Only PNG, JPEG, GIF and WebP pictures can be imported.");
  if (buf.length > LIMITS.image) throw new HttpError(413, "This file is too large.");
  if ((await usedBytes()) + buf.length > LIMITS.quota)
    throw new HttpError(507, "The media storage is full. Ask an administrator to delete unused files.");
  const dir = MEDIA_DIR();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const data = stripImage(buf, type.ext);
  const name = `${randomBytes(16).toString("base64url")}.${type.ext}`;
  if (folder) mkdirSync(folderDir(folder), { recursive: true, mode: 0o700 });
  const final = mediaPath({ name, folder });
  writeFileSync(`${final}.part`, data, { mode: 0o600 });
  renameSync(`${final}.part`, final);
  try {
    return (await one<MediaRow>(
      sql`INSERT INTO media(name, mime, kind, size, original_name, created_by, created_at, folder)
          VALUES (${name}, ${type.mime}, 'image', ${data.length}, ${cleanName(originalName)}, ${userId}, ${now()},
                  ${folder})
          RETURNING *`,
    ))!;
  } catch (e) {
    rmSync(final, { force: true }); // no row, no file
    throw e;
  }
}

export const getMediaByName = (name: string) => one<MediaRow>(sql`SELECT * FROM media WHERE name = ${name}`);

/** A stored file name as it appears in page text (`/media/<name>`). */
const NAME_IN_TEXT = "/media/([A-Za-z0-9_-]{16,40}[.](?:png|jpg|gif|webp|mp4|webm|ogv|mov))";

export type ListedMedia = MediaRow & {
  username: string | null;
  /** pages showing it now */
  used_in: number;
  /** deleted pages in the trash that show it (they'd show a gap after a restore) */
  in_trash: number;
  /** only older versions of pages show it */
  in_history: boolean;
  /** the background image, or used in the custom CSS */
  in_settings: boolean;
  /**
   * where it belongs: a page's folder, the folder of a page in the trash, a new page that isn't
   * saved yet, or the wiki itself (background, custom CSS, files older pages share)
   */
  place: "page" | "trash" | "draft" | "wiki";
  page_slug: string | null;
  page_title: string | null;
};

/** The look (background image) and the owner's CSS can use uploaded images too. */
const IN_SETTINGS = sql`EXISTS (SELECT 1 FROM settings s WHERE s.key IN ('appearance', 'custom_css')
                          AND strpos(s.value, '/media/' || m.name) > 0)`;
/** A file in a folder that neither a page nor a page in the trash has: a new page not saved yet. */
const IN_DRAFT = sql`(m.folder IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pages fp WHERE fp.folder = m.folder)
                      AND NOT EXISTS (SELECT 1 FROM trash ft WHERE ft.folder = m.folder))`;

/** Texts of pages as they are now: each page's text and its language versions (page id, text). */
const PAGE_TEXTS = sql`(SELECT id AS pid, content FROM pages
                        UNION ALL SELECT page_id, content FROM page_translations)`;
/** The same for pages in the trash (trash id, the level they had, text). */
const TRASH_TEXTS = sql`(SELECT id AS tid, access, content FROM trash
                         UNION ALL SELECT tt.trash_id, t.access, tt.content
                         FROM trash_translations tt JOIN trash t ON t.id = tt.trash_id)`;

/**
 * Every file with where it is used and where it belongs. Each text is scanned once for /media/…
 * references (not once per file), so this stays quick with many files and long histories.
 */
export async function listMedia(): Promise<ListedMedia[]> {
  return all<ListedMedia>(
    sql`WITH cur AS (
          SELECT m[1] AS name, COUNT(DISTINCT p.pid) AS n
          FROM ${PAGE_TEXTS} p, regexp_matches(p.content, ${NAME_IN_TEXT}, 'g') m GROUP BY m[1]
        ), bin AS (
          SELECT m[1] AS name, COUNT(DISTINCT t.tid) AS n
          FROM ${TRASH_TEXTS} t, regexp_matches(t.content, ${NAME_IN_TEXT}, 'g') m GROUP BY m[1]
        ), hist AS (
          SELECT DISTINCT m[1] AS name FROM page_revisions r, regexp_matches(r.content, ${NAME_IN_TEXT}, 'g') m
          UNION
          SELECT DISTINCT m[1] FROM trash_revisions r, regexp_matches(r.content, ${NAME_IN_TEXT}, 'g') m
          UNION
          SELECT DISTINCT m[1] FROM page_translation_revisions r, regexp_matches(r.content, ${NAME_IN_TEXT}, 'g') m
          UNION
          SELECT DISTINCT m[1] FROM trash_translation_revisions r, regexp_matches(r.content, ${NAME_IN_TEXT}, 'g') m
        )
        SELECT m.*, u.username, COALESCE(cur.n, 0) AS used_in, COALESCE(bin.n, 0) AS in_trash,
               (hist.name IS NOT NULL AND cur.n IS NULL AND bin.n IS NULL) AS in_history,
               ${IN_SETTINGS} AS in_settings,
               CASE WHEN m.folder IS NULL THEN 'wiki' WHEN fp.id IS NOT NULL THEN 'page'
                    WHEN ft.title IS NOT NULL THEN 'trash' ELSE 'draft' END AS place,
               fp.slug AS page_slug, COALESCE(fp.title, ft.title) AS page_title
        FROM media m
        LEFT JOIN users u ON u.id = m.created_by
        LEFT JOIN cur ON cur.name = m.name
        LEFT JOIN bin ON bin.name = m.name
        LEFT JOIN hist ON hist.name = m.name
        LEFT JOIN pages fp ON fp.folder = m.folder
        LEFT JOIN LATERAL (SELECT t.title FROM trash t WHERE t.folder = m.folder
                           ORDER BY t.deleted_at DESC LIMIT 1) ft ON TRUE
        ORDER BY m.id DESC`,
  );
}

/**
 * Files someone at `level` (signed in as `userId`) may not see, kept from them like the pages:
 *  - a page's pictures follow the page: private when the page is (its own level or a chapter's);
 *  - pictures of a page in the trash: private beyond the level it had;
 *  - pictures of a new page not saved yet: only its uploader sees them;
 *  - the wiki's own files: private when only private pages show them, and neither a page the
 *    person may see nor the look of the wiki (background, custom CSS).
 */
export async function privateMedia(level: Level, userId: number | null = null): Promise<Set<string>> {
  const hidden = await hiddenPages(level);
  const ids = [...hidden];
  const rows = await all<{ name: string }>(
    sql`SELECT name FROM (
          SELECT m[1] AS name FROM ${PAGE_TEXTS} p, regexp_matches(p.content, ${NAME_IN_TEXT}, 'g') m
          WHERE p.pid = ANY(${ids}::bigint[])
          UNION
          SELECT m[1] FROM ${TRASH_TEXTS} t, regexp_matches(t.content, ${NAME_IN_TEXT}, 'g') m WHERE t.access > ${level}
        ) priv
        WHERE EXISTS (SELECT 1 FROM media mm WHERE mm.name = priv.name AND mm.folder IS NULL)
          AND NOT EXISTS (SELECT 1 FROM ${PAGE_TEXTS} p WHERE NOT (p.pid = ANY(${ids}::bigint[]))
                            AND strpos(p.content, '/media/' || priv.name) > 0)
          AND NOT EXISTS (SELECT 1 FROM settings s WHERE s.key IN ('appearance', 'custom_css')
                            AND strpos(s.value, '/media/' || priv.name) > 0)
        UNION
        SELECT m.name FROM media m LEFT JOIN pages fp ON fp.folder = m.folder
        WHERE m.folder IS NOT NULL AND CASE
          WHEN fp.id IS NOT NULL THEN fp.id = ANY(${ids}::bigint[])
          WHEN EXISTS (SELECT 1 FROM trash t WHERE t.folder = m.folder)
            THEN NOT EXISTS (SELECT 1 FROM trash t WHERE t.folder = m.folder AND t.access <= ${level})
          ELSE m.created_by IS DISTINCT FROM ${userId}::bigint END`,
  );
  return new Set(rows.map((r) => r.name));
}

/** A file of the wiki itself: is it shown only by pages beyond `level`? */
async function isPrivateShared(name: string, level: Level): Promise<boolean> {
  if (level >= 2) return false;
  const hidden = await hiddenPages(level);
  const anyPrivateTrash = await one(sql`SELECT 1 FROM trash WHERE access > ${level} LIMIT 1`);
  if (!hidden.size && !anyPrivateTrash) return false;
  const ids = [...hidden];
  const r = await one<{ private: boolean }>(
    sql`SELECT CASE
          WHEN EXISTS (SELECT 1 FROM ${PAGE_TEXTS} p WHERE p.pid = ANY(${ids}::bigint[])
                         AND strpos(p.content, ${`/media/${name}`}) > 0)
            OR EXISTS (SELECT 1 FROM ${TRASH_TEXTS} t WHERE t.access > ${level} AND strpos(t.content, ${`/media/${name}`}) > 0)
          THEN NOT EXISTS (SELECT 1 FROM ${PAGE_TEXTS} p WHERE NOT (p.pid = ANY(${ids}::bigint[]))
                             AND strpos(p.content, ${`/media/${name}`}) > 0)
           AND NOT EXISTS (SELECT 1 FROM settings WHERE key IN ('appearance', 'custom_css')
                             AND strpos(value, ${`/media/${name}`}) > 0)
          ELSE FALSE END AS private`,
  );
  return !!r?.private;
}

/** May someone at `level` (signed in as `userId`) see this file? Checked on every download of a file. */
export async function mayViewMedia(m: MediaRow, level: Level, userId: number | null): Promise<boolean> {
  if (!m.folder) return !(await isPrivateShared(m.name, level));
  const p = await one<{ id: number }>(sql`SELECT id FROM pages WHERE folder = ${m.folder}`);
  if (p) return level >= 2 || (await effectiveAccess(p.id)) <= level;
  const t = await one<{ access: number | null }>(
    sql`SELECT MIN(access) AS access FROM trash WHERE folder = ${m.folder}`,
  );
  if (t && t.access !== null) return t.access <= level;
  return userId !== null && m.created_by === userId;
}

/** One file by name: is it kept from someone at `level`? (Unknown names: by the texts, as before.) */
export async function isPrivateMedia(name: string, level: Level, userId: number | null = null): Promise<boolean> {
  const m = await getMediaByName(name);
  return m ? !(await mayViewMedia(m, level, userId)) : isPrivateShared(name, level);
}

/**
 * For a shared link's visitors: a page's pictures when the page is inside the share; a file of the
 * wiki itself when a page inside the share (or one of its language versions) shows it right now.
 */
export async function shareMayView(m: MediaRow, pageIds: number[]): Promise<boolean> {
  if (m.folder)
    return !!(await one(sql`SELECT 1 FROM pages WHERE folder = ${m.folder} AND id = ANY(${pageIds}::bigint[])`));
  return !!(await one(
    sql`SELECT 1 FROM ${PAGE_TEXTS} p WHERE p.pid = ANY(${pageIds}::bigint[])
          AND strpos(p.content, ${`/media/${m.name}`}) > 0 LIMIT 1`,
  ));
}

/**
 * The files some texts show that the reader may see, by name → where the file is on disk. For
 * downloads (PDF, HTML) that carry the pictures inside: a picture the reader couldn't open in the
 * wiki doesn't end up in their file either.
 */
export async function mediaFilesFor(
  contents: string[],
  may: (m: MediaRow) => Promise<boolean>,
): Promise<Map<string, string>> {
  const names = new Set<string>();
  const re = new RegExp(NAME_IN_TEXT, "g");
  for (const c of contents)
    for (const x of c.matchAll(re)) {
      names.add(x[1]);
      if (names.size >= 2000) break;
    }
  const out = new Map<string, string>();
  if (!names.size) return out;
  for (const m of await all<MediaRow>(sql`SELECT * FROM media WHERE name = ANY(${[...names]}::text[])`)) {
    if (!(await may(m))) continue;
    const f = locateMedia(m);
    if (f) out.set(m.name, f);
  }
  return out;
}

/** Removes the files of deleted rows from disk, then the rows from the database files (see wipe). */
async function removeFiles(rows: MediaRow[]) {
  for (const m of rows) {
    if (!FILE_NAME.test(m.name)) continue;
    rmSync(mediaPath(m), { force: true });
    if (m.folder) rmSync(path.join(/* turbopackIgnore: true */ MEDIA_DIR(), m.name), { force: true }); // not moved yet
  }
  if (rows.length) await wipe(["media"]);
}

/** Removes a page folder from disk once nothing in the database points to it any more. */
async function dropFolderDir(folder: string) {
  if (!FOLDER_RE.test(folder)) return;
  const used = await one(
    sql`SELECT 1 FROM media WHERE folder = ${folder}
        UNION ALL SELECT 1 FROM pages WHERE folder = ${folder}
        UNION ALL SELECT 1 FROM trash WHERE folder = ${folder} LIMIT 1`,
  );
  if (!used) rmSync(folderDir(folder), { recursive: true, force: true });
}

/**
 * Deletes files for good: the database row, the file on disk, and the row's traces in the
 * database files. Uploaders may delete their own files, administrators any. All or nothing.
 */
export async function deleteMediaMany(
  ids: number[],
  actor: { id: number; role: string; isOwner: boolean },
): Promise<MediaRow[]> {
  const priv = await privateMedia(levelOf(actor), actor.id);
  const rows = await tx(async () => {
    // files of private pages beyond the person's level don't exist for them
    const found = (await all<MediaRow>(sql`SELECT * FROM media WHERE id = ANY(${ids}::bigint[]) FOR UPDATE`)).filter(
      (m) => !priv.has(m.name),
    );
    if (actor.role !== "admin" && found.some((m) => m.created_by !== actor.id))
      throw new HttpError(403, "Only the uploader or an administrator can delete this file.");
    await deleteRows(found.map((m) => m.id));
    return found;
  });
  await removeFiles(rows);
  return rows;
}
const deleteRows = (ids: number[]) => run(sql`DELETE FROM media WHERE id = ANY(${ids}::bigint[])`);

export async function deleteMedia(id: number, actor: { id: number; role: string; isOwner: boolean }) {
  const [m] = await deleteMediaMany([id], actor);
  if (!m) throw new HttpError(404, "File not found.");
  return m;
}

/**
 * Deletes every file no page, no page in the trash and not the look (background image, custom CSS)
 * shows (files only older versions show are deleted too — those versions then show a gap). Pictures
 * of a new page that isn't saved yet are left alone (they go after a day on their own). Also
 * removes stray files on disk that have no entry (left over by a crash) and abandoned partial
 * uploads. Administrators only.
 */
export async function deleteUnusedMedia(): Promise<{ files: MediaRow[]; strays: number; bytes: number }> {
  const unused = (await listMedia())
    .filter((m) => m.used_in === 0 && m.in_trash === 0 && !m.in_settings && m.place !== "draft")
    .map((m) => m.id);
  const files = unused.length
    ? await tx(async () => {
        // checked again under the lock: a page saved meanwhile may use one of them now
        const rows = await all<MediaRow>(
          sql`SELECT * FROM media m WHERE m.id = ANY(${unused}::bigint[])
                AND NOT EXISTS (SELECT 1 FROM ${PAGE_TEXTS} p WHERE strpos(p.content, '/media/' || m.name) > 0)
                AND NOT EXISTS (SELECT 1 FROM ${TRASH_TEXTS} t WHERE strpos(t.content, '/media/' || m.name) > 0)
                AND NOT ${IN_SETTINGS} AND NOT ${IN_DRAFT}
              FOR UPDATE`,
        );
        if (rows.length) await deleteRows(rows.map((r) => r.id));
        return rows;
      })
    : [];
  await removeFiles(files);
  const strays = await sweepMediaDir();
  return { files, strays: strays.count, bytes: files.reduce((a, m) => a + m.size, 0) + strays.bytes };
}

/**
 * Files in the media folder that nothing points to: a file without a database entry (older than
 * 10 minutes, so an upload in progress is never touched), an abandoned partial upload (older than
 * an hour), an empty page folder nothing refers to any more. A file that belongs in a page's folder
 * but still lies at the top (a move cut short) is moved there. Called by "delete unused" and the
 * hourly job.
 */
export async function sweepMediaDir(): Promise<{ count: number; bytes: number }> {
  const dir = MEDIA_DIR();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return { count: 0, bytes: 0 };
  }
  const known = new Map(
    (await all<{ name: string; folder: string | null }>(sql`SELECT name, folder FROM media`)).map((r) => [
      r.name,
      r.folder,
    ]),
  );
  const nowMs = Date.now();
  let count = 0,
    bytes = 0;
  const drop = (f: string, size: number) => {
    rmSync(f, { force: true });
    count++;
    bytes += size;
  };
  const isPart = (n: string, age: number) => (n.startsWith(".upload-") || n.endsWith(".part")) && age > 3600_000;
  for (const n of names) {
    const f = path.join(/* turbopackIgnore: true */ dir, n);
    let st;
    try {
      st = lstatSync(f);
    } catch {
      continue;
    }
    if (!st.isFile()) continue; // folders (pages, .import) and links are never touched here
    const age = nowMs - st.mtimeMs;
    const folder = known.get(n);
    if (FILE_NAME.test(n) && folder) {
      // belongs in its page's folder: finish the move (unless it's there already)
      const want = mediaPath({ name: n, folder });
      if (existsSync(want)) drop(f, st.size);
      else {
        mkdirSync(folderDir(folder), { recursive: true, mode: 0o700 });
        renameSync(f, want);
      }
      continue;
    }
    if ((FILE_NAME.test(n) && !known.has(n) && age > 10 * 60_000) || isPart(n, age)) drop(f, st.size);
  }
  // page folders
  let folders: string[] = [];
  try {
    folders = readdirSync(PAGES_DIR());
  } catch {
    /* none yet */
  }
  for (const fo of folders) {
    if (!FOLDER_RE.test(fo)) continue;
    const fd = folderDir(fo);
    let st;
    try {
      st = lstatSync(fd);
    } catch {
      continue;
    }
    if (!st.isDirectory()) continue;
    let inner: string[] = [];
    try {
      inner = readdirSync(fd);
    } catch {
      continue;
    }
    for (const n of inner) {
      const f = path.join(/* turbopackIgnore: true */ fd, n);
      let fst;
      try {
        fst = lstatSync(f);
      } catch {
        continue;
      }
      if (!fst.isFile()) continue;
      const age = nowMs - fst.mtimeMs;
      if (isPart(n, age)) drop(f, fst.size);
      else if (FILE_NAME.test(n) && age > 10 * 60_000 && known.get(n) !== fo) {
        const owner = known.get(n);
        // an entry in another folder whose file is missing gets this one; anything else is a stray
        if (owner && !existsSync(mediaPath({ name: n, folder: owner }))) {
          mkdirSync(folderDir(owner), { recursive: true, mode: 0o700 });
          renameSync(f, mediaPath({ name: n, folder: owner }));
        } else if (owner === null && !existsSync(mediaPath({ name: n, folder: null }))) {
          renameSync(f, mediaPath({ name: n, folder: null }));
        } else drop(f, fst.size);
      }
    }
    try {
      if (!readdirSync(fd).length && nowMs - st.mtimeMs > 10 * 60_000) await dropFolderDir(fo);
    } catch {
      /* gone meanwhile */
    }
  }
  return { count, bytes };
}

export const mediaUsage = async () => ({ used: await usedBytes(), quota: LIMITS.quota });

/* ----------------------------------------------------------- page folders */

type Actor = { id: number; role: string; isOwner: boolean; needs2faSetup?: boolean };
export type FolderPage = { id: number; slug: string; title: string; lang: "de" | "en" | null };

/**
 * The page whose pictures someone wants to manage, by its folder. Editing a page means managing
 * its pictures, and only its own: a page the person can't see is "not found", a page in the trash
 * is out of reach until it's restored. A folder no page has yet is a new page being written: only
 * the person who put files into it may use it (null is returned for it).
 */
export async function editableFolder(folder: string, user: Actor): Promise<FolderPage | null> {
  if (!FOLDER_RE.test(folder)) throw new HttpError(404, "Page not found.");
  const p = await one<FolderPage>(sql`SELECT id, slug, title, lang FROM pages WHERE folder = ${folder}`);
  if (p) {
    if ((await effectiveAccess(p.id)) > levelOf(user)) throw new HttpError(404, "Page not found.");
    return p;
  }
  if (await one(sql`SELECT 1 FROM trash WHERE folder = ${folder} LIMIT 1`))
    throw new HttpError(409, "This page is in the trash. Restore it first.");
  if (await one(sql`SELECT 1 FROM media WHERE folder = ${folder} AND created_by IS DISTINCT FROM ${user.id} LIMIT 1`))
    throw new HttpError(404, "Page not found.");
  return null;
}

/** May a new page take this folder (the one its editor uploaded pictures into)? */
export async function assertFolderClaimable(folder: string, userId: number) {
  if (!FOLDER_RE.test(folder)) throw new HttpError(400, "Invalid picture folder.", "folder");
  const taken = await one(
    sql`SELECT 1 FROM pages WHERE folder = ${folder}
        UNION ALL SELECT 1 FROM trash WHERE folder = ${folder}
        UNION ALL SELECT 1 FROM media WHERE folder = ${folder} AND created_by IS DISTINCT FROM ${userId} LIMIT 1`,
  );
  if (taken) throw new HttpError(400, "Invalid picture folder.", "folder");
}

export const folderMedia = (folder: string) =>
  all<MediaRow>(sql`SELECT * FROM media WHERE folder = ${folder} ORDER BY id`);

/** Which current texts of a page show a file: "" for the page itself, else a version's language. */
export async function folderUsage(pageId: number): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const rows = await all<{ lang: string; name: string }>(
    sql`SELECT DISTINCT t.lang, m[1] AS name FROM (
          SELECT '' AS lang, content FROM pages WHERE id = ${pageId}
          UNION ALL SELECT lang, content FROM page_translations WHERE page_id = ${pageId}
        ) t, regexp_matches(t.content, ${NAME_IN_TEXT}, 'g') m`,
  );
  for (const r of rows) out.set(r.name, [...(out.get(r.name) ?? []), r.lang]);
  return out;
}

/** Gives a picture of a page another name (what people see; the address stays, so nothing breaks). */
export async function renameFolderMedia(folder: string, id: number, name: unknown): Promise<MediaRow> {
  const clean = typeof name === "string" ? cleanName(name) : null;
  if (!clean) throw new HttpError(400, "Enter a name.", "name");
  const r = await one<MediaRow>(
    sql`UPDATE media SET original_name = ${clean} WHERE id = ${id} AND folder = ${folder} RETURNING *`,
  );
  if (!r) throw new HttpError(404, "File not found.");
  return r;
}

/** Deletes a picture of a page for good (uploader or administrator, like any file). */
export async function deleteFolderMedia(folder: string, id: number, actor: Actor): Promise<MediaRow> {
  const m = await tx(async () => {
    const row = await one<MediaRow>(sql`SELECT * FROM media WHERE id = ${id} AND folder = ${folder} FOR UPDATE`);
    if (!row) throw new HttpError(404, "File not found.");
    if (actor.role !== "admin" && row.created_by !== actor.id)
      throw new HttpError(403, "Only the uploader or an administrator can delete this file.");
    await deleteRows([row.id]);
    return row;
  });
  await removeFiles([m]);
  return m;
}

/**
 * Deletes whole page folders for good: every file in them, on disk and in the database. Only
 * folders no page and no page in the trash has any more (a page deleted for good).
 */
export async function deleteFolders(folders: string[]): Promise<number> {
  const list = [...new Set(folders)].filter((f) => FOLDER_RE.test(f));
  if (!list.length) return 0;
  const rows = await tx(() =>
    all<MediaRow>(
      sql`DELETE FROM media m WHERE m.folder = ANY(${list}::text[])
            AND NOT EXISTS (SELECT 1 FROM pages p WHERE p.folder = m.folder)
            AND NOT EXISTS (SELECT 1 FROM trash t WHERE t.folder = m.folder)
          RETURNING *`,
    ),
  );
  await removeFiles(rows);
  for (const f of list) await dropFolderDir(f);
  return rows.length;
}

/** Pictures of new pages that were never saved: gone a day after the last one was put in. */
export async function purgeDraftFolders(maxAge = 86400): Promise<number> {
  const rows = await tx(() =>
    all<MediaRow>(
      sql`DELETE FROM media m WHERE ${IN_DRAFT}
            AND NOT EXISTS (SELECT 1 FROM media m2 WHERE m2.folder = m.folder AND m2.created_at > ${now() - maxAge})
          RETURNING *`,
    ),
  );
  await removeFiles(rows);
  for (const f of new Set(rows.map((r) => r.folder!))) await dropFolderDir(f);
  return rows.length;
}

/**
 * Files from before page folders (and those an import or a restore brings in): a file that exactly
 * one page shows (its text or a language version; also a page in the trash) moves into that page's
 * folder. Files several pages show, and those of the look of the wiki, stay the wiki's own.
 * Runs at start-up, hourly, and after imports and restores; does nothing when there's nothing to do.
 */
export async function adoptSharedMedia(): Promise<number> {
  if (!(await one(sql`SELECT 1 FROM media WHERE folder IS NULL LIMIT 1`))) return 0;
  const moved = await tx(async () => {
    const rows = await all<{ id: number; name: string; folder: string }>(
      sql`WITH texts AS (
            SELECT folder, content FROM pages
            UNION ALL SELECT p.folder, t.content FROM page_translations t JOIN pages p ON p.id = t.page_id
            UNION ALL SELECT folder, content FROM trash
            UNION ALL SELECT t.folder, tt.content FROM trash_translations tt JOIN trash t ON t.id = tt.trash_id
          ), refs AS (
            SELECT m[1] AS name, MIN(x.folder) AS folder, COUNT(DISTINCT x.folder) AS n
            FROM texts x, regexp_matches(x.content, ${NAME_IN_TEXT}, 'g') m GROUP BY m[1]
          )
          SELECT m.id, m.name, refs.folder FROM media m JOIN refs ON refs.name = m.name
          WHERE m.folder IS NULL AND refs.n = 1 AND NOT ${IN_SETTINGS}`,
    );
    for (const r of rows) await run(sql`UPDATE media SET folder = ${r.folder} WHERE id = ${r.id} AND folder IS NULL`);
    return rows;
  });
  // the database says where they belong now; the files follow (a cut-short move: see locateMedia)
  for (const r of moved) {
    const from = path.join(/* turbopackIgnore: true */ MEDIA_DIR(), r.name);
    const to = mediaPath({ name: r.name, folder: r.folder });
    try {
      mkdirSync(folderDir(r.folder), { recursive: true, mode: 0o700 });
      if (existsSync(from) && !existsSync(to)) renameSync(from, to);
    } catch (e) {
      console.error("[media] moving into a page folder:", e instanceof Error ? e.message : e);
    }
  }
  return moved.length;
}
