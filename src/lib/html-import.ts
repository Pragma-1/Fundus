import { BASE_URL } from "./config";
import { classify } from "./embed-url";
import { HttpError } from "./validate";
import { msg } from "./msg";
import {
  attr,
  classes,
  elements,
  find,
  findAll,
  hasClass,
  isEl,
  isText,
  kids,
  parseDocument,
  remove,
  textOf,
  type El,
  type Node,
  type Parent,
} from "./html-dom";

/*
 * HTML → Markdown for importing pages: files exported by Fundus (same Markdown back), Word,
 * Google Docs, LibreOffice, saved web pages, other wikis.
 *
 * The file is parsed like a browser would (parse5), but nothing in it is run, loaded or trusted:
 * only text and a fixed set of structures (headings, paragraphs, emphasis, links, pictures, lists,
 * tables, quotes, code, callouts, details, footnotes, definition lists) become Markdown, and every
 * piece of text is escaped, so the page renders exactly that text — the result then goes through
 * the same renderer and sanitiser as anything typed in the editor. Links keep only http(s), mailto,
 * #anchors and addresses inside the wiki. Pictures inside the file (data: URLs) are handed back as
 * bytes for the normal upload pipeline (type by content, metadata stripped); pictures elsewhere
 * stay links that load only after a click, like any external picture.
 */

export const HTML_LIMITS = {
  /** one HTML file, pictures inside included */
  file: 25 * 1024 * 1024,
  /** the same without the pictures inside it (a page holds 512 KB of text; Word's HTML is bulky) */
  markup: 6 * 1024 * 1024,
  /** elements in one file */
  nodes: 300_000,
  /** nesting the converter follows; deeper content is kept as plain text */
  depth: 200,
  images: 60,
  imageBytes: 15 * 1024 * 1024,
  imagesTotal: 100 * 1024 * 1024,
};

export type HtmlImportOpts = {
  /**
   * A relative address in the file (inside an archive): where it points in the wiki ("/w/slug" for
   * a page, "/media/name" for a file of the archive), or null when it points nowhere we know.
   */
  resolve?: (ref: string, kind: "link" | "media") => string | null;
};
export type HtmlImport = {
  title: string | null;
  markdown: string;
  /** pictures that were inside the file: their placeholder name in the Markdown → bytes */
  images: Map<string, { data: Buffer; ext: string }>;
  warnings: string[];
  /** the table of contents of Fundus's folder export: not a page */
  isIndex: boolean;
  /** from a Fundus export: the page's level and address */
  access: "admins" | "owner" | null;
  slug: string | null;
};

const SKIP = new Set([
  "head",
  "title",
  "meta",
  "link",
  "base",
  "script",
  "noscript",
  "style",
  "template",
  "object",
  "embed",
  "param",
  "applet",
  "svg",
  "math",
  "canvas",
  "map",
  "area",
  "button",
  "select",
  "option",
  "optgroup",
  "datalist",
  "textarea",
  "output",
  "progress",
  "meter",
  "nav",
  "dialog",
  "frameset",
  "frame",
  "source",
  "track",
  "slot",
  "portal",
]);
const BLOCK = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "body",
  "caption",
  "center",
  "details",
  "dd",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "hr",
  "html",
  "iframe",
  "legend",
  "li",
  "main",
  "menu",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
  "video",
  "audio",
  "picture",
]);

type Style = { bold?: boolean; italic?: boolean; strike?: boolean };
type Block = { kind: "para" | "list" | "other"; text: string };
type ICtx = { table?: boolean; link?: boolean; bold?: boolean; italic?: boolean; strike?: boolean; depth: number };

const BR = "\u0001";
const OWN = (() => {
  try {
    return new URL(BASE_URL).origin;
  } catch {
    return "";
  }
})();

/** Text as Markdown that renders as exactly this text (no emphasis, links, lists, embeds … by accident). */
export function escText(s: string): string {
  return s
    .replace(/[\\`*_[\]<>|~^]/g, "\\$&")
    .replace(/==/g, "=\\=")
    .replace(/\+\+/g, "+\\+")
    .replace(/--/g, "-\\-")
    .replace(/:([a-z0-9_+-]{1,40}):/gi, "\\:$1:")
    .replace(/&(?=#?[a-z0-9]{1,32};)/gi, "\\&");
}

/**
 * Escapes what would start a block at the beginning of a line (heading, quote, list, container …).
 * Lines may also begin with Markdown this converter wrote itself: "++inserted++" and "==marked=="
 * stay as they are (escaped text never has two of those signs in a row).
 */
function escLineStart(line: string): string {
  return line.replace(
    /^(\s*)(?:([+=])(?!\2)|([#>:-])|(\d{1,9})(?=[.)]))/,
    (m, sp: string, pm?: string, sign?: string, num?: string) =>
      pm ? `${sp}\\${pm}` : sign ? `${sp}\\${sign}` : num ? `${sp}${num}\\` : m,
  );
}

/** A link target as Markdown accepts it (no spaces or parentheses that would end it early). */
const encUrl = (u: string) =>
  u.replace(/[\s()<>\\]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);

/** Single-line plain label (embed titles are taken literally by the renderer, never as Markdown). */
const label = (s: string, max = 200) =>
  s
    .replace(/[\u0000-\u001f\u007f[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/**
 * The text of an HTML file: byte order mark, else the charset its <meta> names (Word saves
 * windows-1252), else UTF-8.
 */
export function decodeHtml(buf: Buffer): string {
  let text: string;
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) text = new TextDecoder("utf-8").decode(buf.subarray(3));
  else if (buf[0] === 0xff && buf[1] === 0xfe) text = new TextDecoder("utf-16le").decode(buf.subarray(2));
  else if (buf[0] === 0xfe && buf[1] === 0xff) text = new TextDecoder("utf-16be").decode(buf.subarray(2));
  else {
    const head = buf.subarray(0, 4096).toString("latin1");
    const label = /<meta[^>]{0,200}?charset\s*=\s*["']?\s*([\w-]{2,40})/i.exec(head)?.[1]?.toLowerCase() ?? "utf-8";
    let dec: TextDecoder;
    try {
      dec = new TextDecoder(label === "utf-16" || label.startsWith("utf-16") ? "utf-8" : label);
    } catch {
      dec = new TextDecoder("utf-8");
    }
    text = dec.decode(buf);
  }
  if (text.includes("\u0000")) throw new HttpError(400, "This isn’t a text file.");
  return text;
}

export function htmlToMarkdown(html: string, opts: HtmlImportOpts = {}): HtmlImport {
  if (html.length > HTML_LIMITS.file) throw new HttpError(413, "This file is too large.");
  let markup = html.length;
  for (const m of html.matchAll(/data:[^"'\s>]{64,}/g)) markup -= m[0].length;
  if (markup > HTML_LIMITS.markup) throw new HttpError(413, "This file is too large.");
  const doc = parseDocument(html);
  const warnings: string[] = [];
  const images = new Map<string, { data: Buffer; ext: string }>();
  let imageBytes = 0;
  let nodes = 0;
  const abbrs = new Map<string, string>();
  const notes: string[] = [];

  for (const _ of elements(doc))
    if (++nodes > HTML_LIMITS.nodes) throw new HttpError(413, "This file is too complex to import.");

  const metaVal = (name: string) => {
    const m = find(doc, (e) => e.tagName === "meta" && attr(e, "name")?.toLowerCase() === name);
    return m ? (attr(m, "content") ?? "").trim() : null;
  };
  const ours = metaVal("generator") === "Fundus";
  const isIndex = ours && metaVal("fundus:role") === "index";
  const accessRaw = ours ? metaVal("fundus:access") : null;
  const slugRaw = ours ? metaVal("fundus:slug") : null;

  // simple class rules from <style> (Google Docs marks bold and italic with classes)
  const classStyle = new Map<string, Style>();
  for (const st of findAll(doc, (e) => e.tagName === "style")) {
    const css = textOf(st).slice(0, 300_000);
    for (const m of css.matchAll(/\.([A-Za-z_][\w-]{0,40})\s*\{([^{}]{0,2000})\}/g)) {
      const s = styleOf(m[2]);
      if (s.bold || s.italic || s.strike) classStyle.set(m[1], { ...classStyle.get(m[1]), ...s });
    }
  }

  const titleEl = find(doc, (e) => e.tagName === "title");
  const docTitle = titleEl ? label(textOf(titleEl), 500) || null : null;

  // what is never content
  for (const e of [...elements(doc)])
    if (
      SKIP.has(e.tagName) ||
      (e.tagName === "input" && attr(e, "type")?.toLowerCase() !== "checkbox") ||
      (e.tagName === "a" && (hasClass(e, "anchor") || hasClass(e, "footnote-backref"))) ||
      (e.tagName === "hr" && hasClass(e, "footnotes-sep")) ||
      attr(e, "hidden") !== null ||
      attr(e, "aria-hidden") === "true"
    )
      remove(e);

  // where the page is: Fundus's own export, else the one <main> or <article>, else the body
  const body = find(doc, (e) => e.tagName === "body") ?? doc;
  let root: Parent = body;
  let title: string | null = null;
  if (ours) {
    const content = find(doc, (e) => hasClass(e, "fd-content"));
    if (content) root = content;
    const h = find(doc, (e) => e.tagName === "h1" && hasClass(e, "fd-title"));
    if (h) title = label(textOf(h), 500);
  } else {
    const mains = findAll(body, (e) => e.tagName === "main");
    const arts = findAll(body, (e) => e.tagName === "article");
    if (mains.length === 1) root = mains[0];
    else if (arts.length === 1) root = arts[0];
  }
  let dropFirstH1: El | null = null;
  if (!title) {
    const h1 = find(root, (e) => e.tagName === "h1");
    const t = h1 ? label(textOf(h1), 500) : "";
    if (h1 && t) {
      title = t;
      // a heading that only repeats the title goes when it opens the page: the page shows its title anyway
      for (const e of elements(root)) {
        if (e === h1) {
          dropFirstH1 = h1;
          break;
        }
        if (e.tagName === "img" || kids(e).some((k) => isText(k) && k.value.trim())) break;
      }
    } else title = docTitle;
  }
  if (dropFirstH1) remove(dropFirstH1);

  // which elements hold a block element somewhere inside (then they can't be rendered inline):
  // one pass from the leaves up, so it stays linear however deep the file nests
  const holdsBlock = new WeakSet<El>();
  {
    const order: El[] = [...elements(root)];
    for (let i = order.length - 1; i >= 0; i--) {
      const e = order[i];
      if (kids(e).some((k) => isEl(k) && (BLOCK.has(k.tagName) || holdsBlock.has(k)))) holdsBlock.add(e);
    }
  }
  const hasBlock = (el: El) => holdsBlock.has(el);
  const isInline = (n: Node) => isText(n) || (isEl(n) && !BLOCK.has(n.tagName) && !hasBlock(n));

  /* ------------------------------------------------------------- links and pictures */

  const local = (u: URL): string | null => {
    if (u.origin !== OWN) return null;
    if (/^\/w\/[a-z0-9-]{1,80}$/.test(u.pathname)) return u.pathname + (u.hash.length <= 120 ? u.hash : "");
    if (/^\/media\/[A-Za-z0-9_-]{8,60}\.(?:png|jpe?g|gif|webp|mp4|webm|ogv|mov)$/.test(u.pathname)) return u.pathname;
    return null;
  };
  const linkTarget = (raw: string | null): string | null => {
    const h = (raw ?? "").trim();
    if (!h || h.length > 2000) return null;
    if (/^#[\w:.-]{1,120}$/.test(h)) return h;
    if (/^(?:\/w\/[a-z0-9-]{1,80}(?:#[\w:.-]{1,120})?|\/media\/[A-Za-z0-9_-]{8,60}\.[a-z0-9]{2,4})$/.test(h)) return h;
    let u: URL | null = null;
    try {
      u = new URL(h);
    } catch {
      /* relative */
    }
    if (u) {
      if (u.protocol === "mailto:") return /^mailto:[^\s<>"'`\\]{3,254}$/.test(h) ? h : null;
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      if (u.username || u.password) return null;
      // as written when it is a plain address already (so "https://example.org" stays without a "/")
      return local(u) ?? encUrl(/^https?:\/\/[^\s"'<>\\]+$/i.test(h) ? h : u.href);
    }
    if (h.startsWith("//")) return null;
    return opts.resolve?.(h, "link") ?? null;
  };
  const imageSrc = (raw: string | null): string | null => {
    const s = (raw ?? "").trim();
    if (!s) return null;
    const data = /^data:image\/(png|jpe?g|gif|webp);base64,/i.exec(s);
    if (data) {
      const b64 = s.slice(data[0].length).replace(/\s+/g, "");
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null;
      const size = Math.floor((b64.length * 3) / 4);
      if (
        images.size >= HTML_LIMITS.images ||
        size > HTML_LIMITS.imageBytes ||
        imageBytes + size > HTML_LIMITS.imagesTotal
      ) {
        warnings.push(msg("Some pictures inside the file were too large or too many and were left out."));
        return null;
      }
      const buf = Buffer.from(b64, "base64");
      imageBytes += buf.length;
      const ext = data[1].toLowerCase() === "jpeg" ? "jpg" : data[1].toLowerCase();
      const name = `fdimport${images.size}x${Math.random().toString(36).slice(2, 10)}.${ext}`;
      images.set(name, { data: buf, ext });
      return `/media/${name}`;
    }
    if (/^data:/i.test(s)) {
      warnings.push(msg("A picture in a format the wiki doesn’t accept (e.g. SVG) was left out."));
      return null;
    }
    if (/^\/media\/[A-Za-z0-9_-]{8,60}\.(?:png|jpe?g|gif|webp)$/.test(s)) return s;
    let u: URL | null = null;
    try {
      u = new URL(s);
    } catch {
      /* relative */
    }
    if (u) {
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      return local(u) ?? encUrl(u.href);
    }
    const r = opts.resolve?.(s, "media") ?? null;
    if (!r) warnings.push(msg("A picture the file only refers to (not inside it) was left out."));
    return r;
  };

  /* --------------------------------------------------------------------- inline */

  function wrap(marker: string, inner: string): string {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner)!;
    if (!m[2] || m[2] === BR) return inner;
    return `${m[1]}${marker}${m[2]}${marker}${m[3]}`;
  }

  function codeSpan(text: string, c: ICtx): string {
    let t = text.replace(/\s+/g, " ");
    if (!t.trim()) return t ? " " : "";
    if (c.table) t = t.replace(/\|/g, "\\|");
    const run = Math.max(0, ...[...t.matchAll(/`+/g)].map((m) => m[0].length));
    const fence = "`".repeat(run + 1);
    const pad = t.startsWith("`") || t.endsWith("`") ? " " : "";
    return `${fence}${pad}${t}${pad}${fence}`;
  }

  function inline(list: Node[], c: ICtx): string {
    let out = "";
    for (const n of list) out += inlineNode(n, c);
    return out;
  }

  function inlineNode(n: Node, c: ICtx): string {
    if (isText(n)) return escText(n.value.replace(/[ \t\n\r\f]+/g, " "));
    if (!isEl(n)) return "";
    if (c.depth > HTML_LIMITS.depth) return escText(textOf(n).replace(/\s+/g, " "));
    const d: ICtx = { ...c, depth: c.depth + 1 };
    const tag = n.tagName;
    const inner = () => inline(kids(n), d);
    switch (tag) {
      case "br":
        return c.table ? " " : BR;
      case "wbr":
        return "";
      case "strong":
      case "b":
        return c.bold ? inner() : wrap("**", inline(kids(n), { ...d, bold: true }));
      case "em":
      case "i":
      case "cite":
      case "dfn":
      case "var":
        return c.italic ? inner() : wrap("*", inline(kids(n), { ...d, italic: true }));
      case "del":
      case "s":
      case "strike":
        return c.strike ? inner() : wrap("~~", inline(kids(n), { ...d, strike: true }));
      case "ins":
      case "u":
        return wrap("++", inner());
      case "mark":
        return wrap("==", inner());
      case "sub":
      case "sup": {
        if (tag === "sup" && hasClass(n, "footnote-ref")) {
          const a = find(n, (e) => e.tagName === "a");
          const id = /^#fn(\d{1,4})(?::\d{1,4})?$/.exec(a ? (attr(a, "href") ?? "") : "")?.[1];
          if (id) return `[^${id}]`;
        }
        const t = inner().replace(BR, " ").trim();
        if (!t) return "";
        const m = tag === "sub" ? "~" : "^";
        return `${m}${t.replace(/ /g, "\\ ")}${m}`;
      }
      case "code":
      case "kbd":
      case "samp":
      case "tt":
        return codeSpan(textOf(n), c);
      case "q":
        return `"${inner()}"`;
      case "abbr":
      case "acronym": {
        const t = textOf(n).replace(/\s+/g, " ").trim();
        const ti = (attr(n, "title") ?? "").replace(/\s+/g, " ").trim();
        if (t && ti && t.length <= 50 && ti.length <= 200 && !/[\]\n]/.test(t)) abbrs.set(t, ti);
        return inner();
      }
      case "img": {
        const src = imageSrc(attr(n, "src"));
        if (!src) return "";
        const alt = escText(
          (attr(n, "alt") ?? "")
            .replace(/[\u0000-\u001f\u007f\s]+/g, " ")
            .trim()
            .slice(0, 300),
        );
        return `![${alt}](${src})`;
      }
      case "input": {
        // a checkbox outside a task list item: its state as text
        return attr(n, "checked") !== null ? "☑ " : "☐ ";
      }
      case "a": {
        const kind = attr(n, "data-fd-embed");
        const href = linkTarget(attr(n, "href"));
        if (kind && href) {
          const t = label(attr(n, "data-fd-title") ?? textOf(n));
          if (kind === "image") return `![${escText(t)}](${href})`;
          if (classify(href)) return `@[${t}](${href})`;
        }
        if (c.link) return inner(); // no links inside links
        const text = inline(kids(n), { ...d, link: true });
        if (!href) return text;
        const shown = text.replace(new RegExp(BR, "g"), " ").trim();
        if (!shown || (/^https?:\/\/[^\s<>]+$/.test(href) && textOf(n).trim() === href))
          return /^https?:/.test(href) ? `<${href}>` : shown;
        return `[${shown}](${href})`;
      }
      case "video":
      case "audio":
      case "iframe":
        return mediaInline(n);
      case "span":
      case "font":
      default: {
        let s: Style = styleOf(attr(n, "style") ?? "");
        for (const cl of classes(n)) {
          const cs = classStyle.get(cl);
          if (cs) s = { ...cs, ...s };
        }
        let t = inline(kids(n), {
          ...d,
          bold: c.bold || s.bold,
          italic: c.italic || s.italic,
          strike: c.strike || s.strike,
        });
        if (s.strike && !c.strike) t = wrap("~~", t);
        if (s.italic && !c.italic) t = wrap("*", t);
        if (s.bold && !c.bold) t = wrap("**", t);
        if (BLOCK.has(tag)) t = ` ${t} `; // a block inside a line (e.g. a table cell): keep words apart
        return t;
      }
    }
  }

  /** A video, audio or frame: an embed where the wiki knows the kind, else a plain link. */
  function mediaInline(n: El): string {
    const src = attr(n, "src") ?? attr(find(n, (e) => e.tagName === "source") ?? n, "src");
    const kind = attr(n, "data-fd-embed");
    const title = label(attr(n, "data-fd-title") ?? attr(n, "title") ?? "");
    let href = src ? linkTarget(src) : null;
    if (!href && src && n.tagName !== "iframe") {
      const r = opts.resolve?.(src, "media");
      if (r) href = r;
    }
    if (!href) return "";
    const e = classify(href);
    if (e && (e.kind !== "link" || kind)) return `@[${title}](${href})`;
    return `[${escText(title || href)}](${href})`;
  }

  /* --------------------------------------------------------------------- blocks */

  function para(list: Node[], c: ICtx): Block | null {
    let t = inline(list, c);
    t = t.replace(new RegExp(`^[\\s${BR}]+|[\\s${BR}]+$`, "g"), "");
    if (!t) return null;
    t = t.replace(new RegExp(` *${BR}+ *`, "g"), "\\\n").replace(/ {2,}/g, " ");
    return { kind: "para", text: t.split("\n").map(escLineStart).join("\n") };
  }

  const indent = (s: string, n: number) =>
    s
      .split("\n")
      .map((l, i) => (i === 0 || !l ? l : " ".repeat(n) + l))
      .join("\n");
  const join = (bs: Block[]) => bs.map((b) => b.text).join("\n\n");
  const fenceLen = (s: string, ch: string) =>
    Math.max(2, ...[...s.matchAll(new RegExp(`^ *(\\${ch}{3,})`, "gm"))].map((m) => m[1].length)) + 1;

  function blocks(parent: Parent, c: ICtx): Block[] {
    const out: Block[] = [];
    let run: Node[] = [];
    const flush = () => {
      if (run.length) {
        const p = para(run, c);
        if (p) out.push(p);
      }
      run = [];
    };
    for (const n of kids(parent)) {
      if (isInline(n)) {
        run.push(n);
        continue;
      }
      flush();
      if (isEl(n)) out.push(...block(n, c));
    }
    flush();
    return out;
  }

  function block(el: El, c: ICtx): Block[] {
    if (c.depth > HTML_LIMITS.depth) {
      const t = escText(textOf(el).replace(/\s+/g, " ").trim());
      return t ? [{ kind: "para", text: escLineStart(t) }] : [];
    }
    const d: ICtx = { ...c, depth: c.depth + 1 };
    const tag = el.tagName;
    if (/^h[1-6]$/.test(tag)) {
      const t = inline(kids(el), d)
        .replace(new RegExp(BR, "g"), " ")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/(\s)(#+)$/, (_m, sp: string, h: string) => `${sp}${h.replace(/#/g, "\\#")}`);
      return t ? [{ kind: "other", text: `${"#".repeat(Number(tag[1]))} ${t}` }] : [];
    }
    switch (tag) {
      case "hr":
        return [{ kind: "other", text: "---" }];
      case "pre": {
        const code = find(el, (e) => e.tagName === "code");
        const cls = `${attr(el, "class") ?? ""} ${code ? (attr(code, "class") ?? "") : ""}`;
        const lang = /(?:^|\s)(?:language|lang)-([\w#+.-]{1,30})(?:\s|$)/.exec(cls)?.[1] ?? "";
        const text = textOf(el).replace(/\r\n?/g, "\n").replace(/\n$/, "");
        const ticks = Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1));
        const f = "`".repeat(ticks);
        return [{ kind: "other", text: `${f}${lang}\n${text}\n${f}` }];
      }
      case "blockquote": {
        const inner = join(blocks(el, d));
        if (!inner) return [];
        return [
          {
            kind: "other",
            text: inner
              .split("\n")
              .map((l) => (l ? `> ${l}` : ">"))
              .join("\n"),
          },
        ];
      }
      case "ul":
      case "ol":
      case "menu":
        return list(el, d);
      case "dl":
        return deflist(el, d);
      case "table":
        return table(el, d);
      case "details": {
        const sum = find(el, (e) => e.tagName === "summary");
        const s = sum ? label(textOf(sum)) : "";
        if (sum) remove(sum);
        return container("details", s, blocks(el, d));
      }
      case "summary":
        return blocks(el, d);
      case "section":
        if (hasClass(el, "footnotes")) {
          footnotes(el, d);
          return [];
        }
        return blocks(el, d);
      case "div": {
        const cl = classes(el);
        const kind = ["info", "tip", "warning", "danger"].find((k) => cl.has(`callout-${k}`));
        if (cl.has("callout") && kind) {
          const tEl = find(el, (e) => e.tagName === "p" && hasClass(e, "callout-title"));
          const t = tEl ? label(textOf(tEl)) : "";
          if (tEl) remove(tEl);
          return container(kind, t, blocks(el, d));
        }
        return blocks(el, d);
      }
      case "figure": {
        const v = find(el, (e) => e.tagName === "video");
        if (v) {
          const cap = find(el, (e) => e.tagName === "figcaption");
          if (cap && attr(v, "data-fd-title") === null) v.attrs.push({ name: "data-fd-title", value: textOf(cap) });
          const t = mediaInline(v);
          return t ? [{ kind: "para", text: t }] : [];
        }
        return blocks(el, d);
      }
      case "video":
      case "audio":
      case "iframe": {
        const t = mediaInline(el);
        return t ? [{ kind: "para", text: t }] : [];
      }
      default:
        return blocks(el, d);
    }
  }

  function container(kind: string, title: string, inner: Block[]): Block[] {
    const body = join(inner);
    const n = fenceLen(body, ":");
    const f = ":".repeat(n);
    return [{ kind: "other", text: `${f} ${kind}${title ? ` ${title}` : ""}\n${body}${body ? "\n" : ""}${f}` }];
  }

  function list(el: El, c: ICtx): Block[] {
    const ordered = el.tagName === "ol";
    const startRaw = Number.parseInt(attr(el, "start") ?? "1", 10);
    let num = Number.isSafeInteger(startRaw) && startRaw >= 0 && startRaw < 1e9 ? startRaw : 1;
    const items: string[] = [];
    let loose = false;
    let lastMarker = 2;
    for (const n of kids(el)) {
      if (isText(n) && !n.value.trim()) continue;
      let content: Block[];
      let task = "";
      if (isEl(n) && n.tagName === "li") {
        const box = leadingCheckbox(n);
        if (box) {
          task = attr(box, "checked") !== null ? "[x] " : "[ ] ";
          remove(box);
        }
        content = blocks(n, c);
      } else if (isEl(n) && (n.tagName === "ul" || n.tagName === "ol") && items.length) {
        // a list right inside a list (common in pasted HTML): it belongs to the item before it
        const sub = list(n, c)
          .map((b) => b.text)
          .join("\n");
        items[items.length - 1] += `\n${sub
          .split("\n")
          .map((l) => (l ? " ".repeat(lastMarker) + l : l))
          .join("\n")}`;
        continue;
      } else if (isEl(n)) content = block(n, c);
      else {
        const p = para([n], c);
        content = p ? [p] : [];
      }
      const marker = ordered ? `${num}. ` : "- ";
      lastMarker = marker.length;
      num++;
      let text: string;
      if (!content.length) text = "";
      else {
        // a paragraph followed by sub-lists stays a tight item; anything else is a loose list
        const tight =
          content.length === 1 || (content[0].kind === "para" && content.slice(1).every((b) => b.kind === "list"));
        if (!tight) loose = true;
        text = content.map((b) => b.text).join(tight ? "\n" : "\n\n");
      }
      items.push(marker + task + indent(text, marker.length));
    }
    if (!items.length) return [];
    return [{ kind: "list", text: items.join(loose ? "\n\n" : "\n") }];
  }

  /** A checkbox before any text of a list item: a task list item. */
  function leadingCheckbox(li: El): El | null {
    const stack: Node[] = [...kids(li)].reverse();
    while (stack.length) {
      const n = stack.pop()!;
      if (isText(n)) {
        if (n.value.trim()) return null;
        continue;
      }
      if (!isEl(n)) continue;
      if (n.tagName === "input") return attr(n, "type")?.toLowerCase() === "checkbox" ? n : null;
      if (n.tagName === "img" || n.tagName === "ul" || n.tagName === "ol") return null;
      for (let i = n.childNodes.length - 1; i >= 0; i--) stack.push(n.childNodes[i] as Node);
    }
    return null;
  }

  function deflist(el: El, c: ICtx): Block[] {
    const out: string[] = [];
    let cur = "";
    for (const n of kids(el)) {
      if (!isEl(n)) continue;
      if (n.tagName === "dt") {
        if (cur) out.push(cur);
        const t = inline(kids(n), c).replace(new RegExp(BR, "g"), " ").replace(/\s+/g, " ").trim();
        cur = t ? escLineStart(t) : "";
      } else if (n.tagName === "dd") {
        const body = join(blocks(n, c));
        if (!body) continue;
        if (!cur) cur = "\\-"; // a definition without a term
        cur += `\n: ${indent(body, 2)}`;
      }
    }
    if (cur) out.push(cur);
    return out.length ? [{ kind: "other", text: out.join("\n\n") }] : [];
  }

  function table(el: El, c: ICtx): Block[] {
    const rows: El[] = [];
    for (const n of kids(el)) {
      if (!isEl(n)) continue;
      if (n.tagName === "tr") rows.push(n);
      else if (["thead", "tbody", "tfoot"].includes(n.tagName))
        for (const r of kids(n)) if (isEl(r) && r.tagName === "tr") rows.push(r);
    }
    const caption = find(el, (e) => e.tagName === "caption");
    const grid: string[][] = [];
    const aligns: string[] = [];
    for (const r of rows) {
      const cells: string[] = [];
      for (const cell of kids(r)) {
        if (!isEl(cell) || (cell.tagName !== "td" && cell.tagName !== "th")) continue;
        const t = blocks(cell, { ...c, table: true })
          .map((b) => b.text)
          .join(" ")
          .replace(/\\\n/g, " ")
          .replace(/\n+/g, " ")
          .replace(/(?<!\\)\|/g, "\\|")
          .trim();
        if (grid.length === 0) {
          const a = (
            /text-align:\s*(left|right|center)/i.exec(attr(cell, "style") ?? "")?.[1] ??
            attr(cell, "align") ??
            ""
          ).toLowerCase();
          aligns.push(a);
        }
        cells.push(t);
        const span = Math.min(50, Math.max(1, Number.parseInt(attr(cell, "colspan") ?? "1", 10) || 1));
        for (let i = 1; i < span; i++) {
          cells.push("");
          if (grid.length === 0) aligns.push("");
        }
      }
      if (cells.length) grid.push(cells);
    }
    if (!grid.length) return caption ? blocks(caption, c) : [];
    const cols = Math.min(100, Math.max(...grid.map((r) => r.length)));
    const line = (r: string[]) => `| ${Array.from({ length: cols }, (_, i) => r[i] ?? "").join(" | ")} |`;
    const sep = `| ${Array.from({ length: cols }, (_, i) =>
      aligns[i] === "center" ? ":---:" : aligns[i] === "right" ? "---:" : aligns[i] === "left" ? ":---" : "---",
    ).join(" | ")} |`;
    const out: Block[] = [];
    if (caption) {
      const cap = para(kids(caption), c);
      remove(caption);
      if (cap) out.push(cap);
    }
    out.push({ kind: "other", text: [line(grid[0]), sep, ...grid.slice(1).map(line)].join("\n") });
    return out;
  }

  function footnotes(sec: El, c: ICtx) {
    for (const li of findAll(sec, (e) => e.tagName === "li")) {
      const id = /^fn(\d{1,4})$/.exec(attr(li, "id") ?? "")?.[1];
      if (!id) continue;
      const body = join(blocks(li, c));
      notes.push(`[^${id}]: ${indent(body, 4)}`);
    }
  }

  const ctx: ICtx = { depth: 0 };
  let md = join(blocks(root, ctx));
  if (notes.length) md += `\n\n${notes.join("\n")}`;
  if (abbrs.size) md += `\n\n${[...abbrs].map(([k, v]) => `*[${k}]: ${v}`).join("\n")}`;
  md = md.trim();
  return {
    title: title || null,
    markdown: md ? `${md}\n` : "",
    images,
    warnings: [...new Set(warnings)],
    isIndex,
    access: accessRaw === "admins" || accessRaw === "owner" ? accessRaw : null,
    slug: slugRaw && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slugRaw) && slugRaw.length <= 80 ? slugRaw : null,
  };
}

/** Bold, italic and strike-through from a style attribute or a CSS rule body. */
function styleOf(css: string): Style {
  const s: Style = {};
  // declaration by declaration, each test anchored: linear however long the attribute is
  for (const d of css.slice(0, 4000).split(";")) {
    if (/^\s*font-weight\s*:\s*(?:bold|bolder|[6-9]00)\b/i.test(d)) s.bold = true;
    else if (/^\s*font-style\s*:\s*italic\b/i.test(d)) s.italic = true;
    else if (/^\s*text-decoration(?:-line)?\s*:[^:]*\bline-through\b/i.test(d)) s.strike = true;
  }
  return s;
}
