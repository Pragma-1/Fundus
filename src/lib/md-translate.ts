import { createHash } from "node:crypto";
import { parseInlineIn, parseWithEnv, type Token } from "./markdown";

/*
 * Machine translation of a Markdown page without breaking it.
 *
 * The page is never sent as Markdown. It is split into units: the text of every paragraph,
 * heading, list item, table cell, footnote and definition (each "inline" of the parser), and the
 * titles of callouts and collapsible blocks. Everything in a unit that must not change becomes an
 * XML placeholder the translation service keeps in place: code, links' addresses, pictures,
 * videos, emoji, footnote marks and line breaks become <x i="n"/>; emphasis, strike-through,
 * highlights and link texts become <t i="n">…</t>, so their content is translated with the
 * sentence around it.
 *
 * Nothing is trusted on the way back:
 *  - a unit is only sent if turning it into placeholders and back gives exactly the original
 *    (same formatting, same text) — otherwise it stays as written;
 *  - a translated unit is only used if every placeholder comes back exactly once, properly
 *    nested, and the Markdown made from it parses to the same structure (same links, code,
 *    pictures, emphasis …) as the original unit;
 *  - the whole page is then parsed again and compared with the original block by block (headings,
 *    lists, tables, code blocks, callouts). A unit that changes the structure is put back to the
 *    original text, and the comparison repeats.
 * Code blocks, link addresses, page addresses and everything outside the units are never touched.
 */

export type Ph = { kind: "pair"; open: string; close: string } | { kind: "raw"; raw: string } | { kind: "br" };
type Range = { line: number; start: number; end: number };

export type Unit = {
  /** position among the units (document order) */
  id: number;
  kind: "inline" | "plain";
  /** what is sent: XML with placeholders (inline) or escaped text (plain) */
  xml: string;
  /** sha256 of the xml: the key of the translation memory */
  key: string;
  ph: Ph[];
  ranges: Range[];
  /** what continuation lines start with (for hard line breaks in a translation) */
  contPrefix: string | null;
  /** readable text of the original, for people (review lists) */
  text: string;
  /** false: kept as written (nothing to translate, or it couldn't be done safely) */
  translatable: boolean;
  /** the inline's fingerprint (inline units) */
  skeleton: string;
  /** the inline token this unit came from: its index among the document's inline tokens */
  inlineNo: number;
};

export type Segmented = {
  src: string;
  units: Unit[];
  tokens: Token[];
};

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const xmlEsc = (s: string) => s.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
const LETTER = /\p{L}/u;

/* ------------------------------------------------------------ fingerprints */

/** Tokens a heading's permalink and a task-list checkbox add: not in the source text. */
function visibleChildren(children: Token[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < children.length; i++) {
    const c = children[i];
    if (c.type === "link_open" && c.attrGet("class") === "anchor") {
      while (i < children.length && children[i].type !== "link_close") i++;
      // the space before the permalink
      if (out.length && out[out.length - 1].type === "text" && out[out.length - 1].content === " ") out.pop();
      continue;
    }
    if (c.type === "html_inline" && i === 0 && c.content.startsWith('<input class="task-list-item-checkbox"')) continue;
    out.push(c);
  }
  return out;
}

/** Everything about an inline except its words: what a translation must leave exactly as it is. */
export function skeleton(children: Token[]): string {
  const parts: string[] = [];
  for (const c of visibleChildren(children)) {
    switch (c.type) {
      case "text":
      case "softbreak":
      case "abbr_open":
      case "abbr_close":
        break;
      case "link_open":
        parts.push(`a(${c.attrGet("href") ?? ""}|${c.attrGet("title") ?? ""}|${c.attrGet("class") ?? ""})`);
        break;
      case "image":
        parts.push(`img(${c.attrGet("src") ?? ""}|${c.attrGet("title") ?? ""}|${c.content})`);
        break;
      case "code_inline":
        parts.push(`code(${c.content})`);
        break;
      case "emoji":
        parts.push(`emoji(${c.markup})`);
        break;
      case "footnote_ref":
        parts.push(`fn(${String((c.meta as { label?: string } | null)?.label ?? "")})`);
        break;
      case "media_embed":
        parts.push(`media(${String((c.meta as { url?: string }).url)})`);
        break;
      default:
        parts.push(
          c.content && !c.type.endsWith("_open") && !c.type.endsWith("_close") ? `${c.type}(${c.content})` : c.type,
        );
    }
  }
  return parts.join(" ");
}

/** The words of an inline, as a reader sees them. */
function textOf(children: Token[]): string {
  let s = "";
  for (const c of visibleChildren(children)) {
    if (c.type === "text") s += c.content;
    else if (c.type === "softbreak" || c.type === "hardbreak") s += " ";
    else if (c.type === "code_inline") s += c.content;
  }
  return s.replace(/\s+/g, " ").trim();
}

/* ------------------------------------------------------- inline ⇄ XML text */

const PAIRS: Record<string, string> = {
  strong_open: "**",
  em_open: "*",
  s_open: "~~",
  sub_open: "~",
  sup_open: "^",
  mark_open: "==",
  ins_open: "++",
};

function codeSpan(content: string, fence: string): string {
  const pad = /^`|`$/.test(content) || (/^ /.test(content) && / $/.test(content) && /[^ ]/.test(content));
  return pad ? `${fence} ${content} ${fence}` : `${fence}${content}${fence}`;
}

/** A link destination as Markdown: in <…> when it contains anything that would end it. */
function dest(href: string): string | null {
  if (/[\n\r]/.test(href)) return null;
  if (href === "" || /[\s()<>\\]/.test(href)) return `<${href.replace(/[<>\\]/g, (c) => encodeURIComponent(c))}>`;
  return href;
}
function linkTitle(title: string | null): string | null {
  if (!title) return "";
  if (/[\n\r]/.test(title)) return null;
  return ` "${title.replace(/["\\]/g, "\\$&")}"`;
}

/** The inline as XML with placeholders; null when it holds something this can't express. */
export function toXml(children: Token[], ph: Ph[]): string | null {
  const kids = visibleChildren(children);
  let out = "";
  const stack: Token[] = [];
  const raw = (r: string) => (out += `<x i="${ph.push({ kind: "raw", raw: r }) - 1}"/>`);
  for (let i = 0; i < kids.length; i++) {
    const c = kids[i];
    switch (c.type) {
      case "text":
        out += xmlEsc(c.content);
        break;
      case "softbreak":
        out += " ";
        break;
      case "hardbreak":
        out += `<x i="${ph.push({ kind: "br" }) - 1}"/>`;
        break;
      case "code_inline":
        raw(codeSpan(c.content, c.markup || "`"));
        break;
      case "emoji":
        if (!/^[\w+-]+$/.test(c.markup)) return null;
        raw(`:${c.markup}:`);
        break;
      case "footnote_ref": {
        const label = (c.meta as { label?: unknown } | null)?.label;
        if (typeof label !== "string" || !label || /[\s\]]/.test(label)) return null;
        raw(`[^${label}]`);
        break;
      }
      case "media_embed": {
        const m = c.meta as { url?: unknown; title?: unknown };
        if (typeof m.url !== "string" || typeof m.title !== "string") return null;
        raw(`@[${m.title}](${m.url})`);
        break;
      }
      case "image": {
        const d = dest(String(c.attrGet("src") ?? ""));
        const tt = linkTitle(c.attrGet("title") as string | null);
        if (d === null || tt === null || /[\n\r]/.test(c.content)) return null;
        raw(`![${c.content}](${d}${tt})`);
        break;
      }
      case "abbr_open":
      case "abbr_close":
        break;
      case "link_open": {
        const href = String(c.attrGet("href") ?? "");
        if (c.markup === "autolink" || c.markup === "linkify") {
          let inner = "";
          while (++i < kids.length && kids[i].type !== "link_close") {
            if (kids[i].type !== "text") return null;
            inner += kids[i].content;
          }
          if (i >= kids.length || !inner) return null;
          raw(c.markup === "autolink" ? `<${inner}>` : inner);
          break;
        }
        if (c.attrGet("class") === "wikilink") {
          if (!/^\/w\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(href)) return null;
          out += `<t i="${ph.push({ kind: "pair", open: `[[${href.slice(3)}|`, close: "]]" }) - 1}">`;
        } else {
          const d = dest(href);
          const tt = linkTitle(c.attrGet("title") as string | null);
          if (d === null || tt === null) return null;
          out += `<t i="${ph.push({ kind: "pair", open: "[", close: `](${d}${tt})` }) - 1}">`;
        }
        stack.push(c);
        break;
      }
      case "link_close":
        if (stack.pop()?.type !== "link_open") return null;
        out += "</t>";
        break;
      default: {
        const open = PAIRS[c.type];
        if (open) {
          out += `<t i="${ph.push({ kind: "pair", open, close: open }) - 1}">`;
          stack.push(c);
          break;
        }
        if (c.type.endsWith("_close") && PAIRS[c.type.replace(/_close$/, "_open")]) {
          if (stack.pop()?.type !== c.type.replace(/_close$/, "_open")) return null;
          out += "</t>";
          break;
        }
        return null;
      }
    }
  }
  return stack.length ? null : out.replace(/\s+/g, " ").trim();
}

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function decodeXmlText(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n < 0x110000 && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : m;
    }
    return ENTITY[e.toLowerCase()] ?? m;
  });
}

type Piece = { k: "text"; s: string } | { k: "open" | "close" | "raw"; id: number };

/** Parses the translated XML: text and our placeholders only, each used exactly once, properly nested. */
function parsePieces(xml: string, ph: Ph[]): Piece[] | null {
  const out: Piece[] = [];
  const seen = new Set<number>();
  const stack: number[] = [];
  const re = /<\/t\s*>|<t\s+i="(\d{1,4})"\s*>|<x\s+i="(\d{1,4})"\s*\/>|<x\s+i="(\d{1,4})"\s*><\/x\s*>|[^<]+|</gy;
  let m: RegExpExecArray | null;
  while (re.lastIndex < xml.length && (m = re.exec(xml))) {
    const tok = m[0];
    if (tok === "<") return null; // anything else that looks like a tag
    if (!tok.startsWith("<")) {
      out.push({ k: "text", s: decodeXmlText(tok) });
      continue;
    }
    if (tok.startsWith("</")) {
      const id = stack.pop();
      if (id === undefined) return null;
      out.push({ k: "close", id });
      continue;
    }
    const id = Number(m[1] ?? m[2] ?? m[3]);
    if (!(id < ph.length) || seen.has(id)) return null;
    seen.add(id);
    const p = ph[id];
    if (m[1] !== undefined) {
      if (p.kind !== "pair") return null;
      stack.push(id);
      out.push({ k: "open", id });
    } else {
      if (p.kind === "pair") return null;
      out.push({ k: "raw", id });
    }
  }
  if (re.lastIndex !== xml.length && xml.length) return null;
  if (stack.length || seen.size !== ph.length) return null;
  return out;
}

/** Markdown for translated text inside an inline: nothing in it can become markup. */
const mdEsc = (s: string) =>
  s
    .replace(/[\\`*_[\]<~^|]/g, "\\$&")
    .replace(/([=+])(?=\1)/g, "\\$1")
    .replace(/&(?=#?[a-z0-9]+;)/gi, "\\&");

/** What would start a block at the beginning of a line ("# ", "- ", "1. ", "> " …) is escaped. */
const escLineStart = (s: string) => s.replace(/^([#>+\-=:])/, "\\$1").replace(/^(\d{1,9})([.)])/, "$1\\$2");

const BR = "\u0000BR\u0000";

/** The translated XML of a unit as Markdown, or null when it can't be used. */
export function fromXml(xml: string, unit: Pick<Unit, "ph" | "kind">): string | null {
  if (unit.kind === "plain") {
    if (/</.test(xml.replace(/&lt;/g, ""))) return null;
    const t = decodeXmlText(xml).replace(/\s+/g, " ").trim();
    return t && !/[\u0000-\u001f]/.test(t) ? t : null;
  }
  const pieces = parsePieces(xml.replace(/[\r\n\t]+/g, " "), unit.ph);
  if (!pieces) return null;
  // spaces just inside a pair go outside it ("** word**" would not be bold)
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (p.k === "open") {
      const n = pieces[i + 1];
      if (n?.k === "text") {
        const lead = /^\s+/.exec(n.s)?.[0];
        if (lead) {
          n.s = n.s.slice(lead.length);
          pieces.splice(i, 0, { k: "text", s: lead });
          i++;
        }
      }
    } else if (p.k === "close") {
      const b = pieces[i - 1];
      if (b?.k === "text") {
        const trail = /\s+$/.exec(b.s)?.[0];
        if (trail) {
          b.s = b.s.slice(0, -trail.length);
          pieces.splice(i + 1, 0, { k: "text", s: trail });
        }
      }
    }
  }
  let out = "";
  for (const p of pieces) {
    if (p.k === "text") out += mdEsc(p.s.replace(/[\u0000-\u001f]/g, " "));
    else {
      const h = unit.ph[p.id];
      if (h.kind === "br") out += BR;
      else if (h.kind === "raw") out += h.raw;
      else out += p.k === "open" ? h.open : h.close;
    }
  }
  out = out.replace(/ {2,}/g, " ").trim();
  return out
    .split(BR)
    .map((part) => escLineStart(part.trim()))
    .join(BR);
}

/* ------------------------------------------------------------ segmenting */

/**
 * Where an inline's text is in the source lines: one range per line of its content. Continuation
 * lines may only have indentation or quote markers before the text and nothing after it.
 */
function locate(
  lines: string[],
  map: [number, number],
  content: string,
  cursor: Map<number, number>,
  inTable: boolean,
): Range[] | null {
  const parts = content.split("\n");
  if (parts.length > map[1] - map[0]) return null;
  const out: Range[] = [];
  for (let k = 0; k < parts.length; k++) {
    const ln = map[0] + k;
    const line = lines[ln];
    if (line === undefined) return null;
    const from = cursor.get(ln) ?? 0;
    // the first line's text ends it (after a list marker, "#", "[^1]:" …: take the last match);
    // table cells come one after another
    const at = k === 0 && !inTable ? line.lastIndexOf(parts[k]) : line.indexOf(parts[k], from);
    if (at < 0 || !parts[k]) return null;
    if (k > 0 && (!/^[ \t>]*$/.test(line.slice(0, at)) || line.slice(at + parts[k].length).trim() !== "")) return null;
    if (k === 0 && parts.length > 1 && line.slice(at + parts[k].length).trim() !== "") return null;
    out.push({ line: ln, start: at, end: at + parts[k].length });
    cursor.set(ln, at + parts[k].length);
  }
  return out;
}

const CONTAINERS = ["info", "tip", "warning", "danger", "details"];

/** Splits a page into units (see the top of this file). */
export function segment(rawSrc: string): Segmented {
  const src = rawSrc.replace(/\r\n?/g, "\n");
  const lines = src.split("\n");
  const { tokens, env } = parseWithEnv(src);
  const units: Unit[] = [];
  const cursor = new Map<number, number>();
  let inlineNo = 0;
  let outer: [number, number] | null = null;
  let lastLine = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.map && t.nesting === 1) outer = t.map as [number, number];
    if (t.type.startsWith("container_") && t.nesting === 1 && t.map) {
      const info = t.info.trim();
      const kind = CONTAINERS.find((k) => info === k || info.startsWith(`${k} `));
      const title = kind ? info.slice(kind.length).trim() : "";
      const line = lines[t.map[0]];
      const at = title ? line.lastIndexOf(title) : -1;
      if (title && at > line.indexOf(kind!) && LETTER.test(title)) {
        const xml = xmlEsc(title);
        units.push({
          id: units.length,
          kind: "plain",
          xml,
          key: sha(`plain|${xml}`),
          ph: [],
          ranges: [{ line: t.map[0], start: at, end: at + title.length }],
          contPrefix: null,
          text: title,
          translatable: true,
          skeleton: "",
          inlineNo: -1,
        });
      }
      continue;
    }
    if (t.type !== "inline") continue;
    const no = inlineNo++;
    const children = t.children ?? [];
    const base = { id: units.length, kind: "inline" as const, contPrefix: null, inlineNo: no };
    const inTable = i > 0 && (tokens[i - 1].type === "td_open" || tokens[i - 1].type === "th_open");
    // table cells and definition terms have no lines of their own: the first line of their row or
    // list (from where the previous one was found) that holds the text
    let map = t.map as [number, number] | null;
    if (!map && outer && t.content.trim() && !t.content.includes("\n")) {
      for (let ln = Math.max(outer[0], lastLine); ln < outer[1]; ln++)
        if ((lines[ln] ?? "").indexOf(t.content.trim(), cursor.get(ln) ?? 0) >= 0) {
          map = [ln, ln + 1];
          break;
        }
    }
    // (a task item's text starts after "[ ]"; the space before it belongs to the marker)
    const content = t.content.replace(/^[ \t]+/, "");
    const ranges = map ? locate(lines, map, content, cursor, inTable) : null;
    if (ranges?.length) lastLine = ranges[ranges.length - 1].line;
    const skel = skeleton(children);
    const text = textOf(children);
    const ph: Ph[] = [];
    const xml = ranges ? toXml(children, ph) : null;
    let ok = !!ranges && xml !== null && LETTER.test(xml.replace(/<[^>]*>/g, ""));
    let contPrefix: string | null = null;
    if (ok && ranges!.length > 1) contPrefix = lines[ranges![1].line].slice(0, ranges![1].start);
    if (ok) {
      // the round trip without translating must give back exactly the original
      const back = fromXml(xml!, { kind: "inline", ph });
      const kids = back === null ? null : parseInlineIn(back.split(BR).join("\\\n"), env);
      ok = !!kids && skeleton(kids) === skel && textOf(kids) === text;
    }
    units.push({
      ...base,
      id: units.length,
      xml: xml ?? "",
      key: sha(`inline|${xml ?? ""}`),
      ph,
      ranges: ranges ?? [],
      contPrefix,
      text,
      translatable: ok,
      skeleton: skel,
    });
  }
  return { src, units, tokens };
}

/* --------------------------------------------------------------- rebuild */

/** The page with the given units replaced (Markdown of each unit's translation). */
function assemble(seg: Segmented, md: Map<number, string>): string {
  const lines = seg.src.split("\n");
  type Edit = { start: number; end: number; text: string };
  const edits = new Map<number, Edit[]>();
  const drop = new Set<number>();
  const after = new Map<number, string[]>();
  for (const u of seg.units) {
    const m = md.get(u.id);
    if (m === undefined) continue;
    const parts = m.split(BR);
    const [first, ...rest] = u.ranges;
    const add = (ln: number, e: Edit) => (edits.get(ln) ?? edits.set(ln, []).get(ln)!).push(e);
    add(first.line, { start: first.start, end: first.end, text: parts.length > 1 ? `${parts[0]}\\` : parts[0] });
    if (parts.length > 1)
      after.set(
        first.line,
        parts.slice(1).map((p, k) => `${u.contPrefix ?? ""}${p}${k < parts.length - 2 ? "\\" : ""}`),
      );
    for (const r of rest) {
      add(r.line, { start: r.start, end: r.end, text: "" });
      drop.add(r.line);
    }
  }
  const out: string[] = [];
  for (let ln = 0; ln < lines.length; ln++) {
    let line = lines[ln];
    for (const e of (edits.get(ln) ?? []).sort((a, b) => b.start - a.start))
      line = line.slice(0, e.start) + e.text + line.slice(e.end);
    if (!drop.has(ln)) out.push(line);
    for (const extra of after.get(ln) ?? []) out.push(extra);
  }
  return out.join("\n");
}

/** Fingerprint of the blocks of a page, with the index of the inline each entry belongs to. */
type Print = {
  p: string;
  /** the inline this entry belongs to: an inline itself, the next one for an opening token, the last one for a closing token */ inline: number;
};
function blockPrint(tokens: Token[]): Print[] {
  const out: (Print & { nesting: number })[] = [];
  let inl = -1;
  for (const t of tokens) {
    if (t.type === "inline") {
      inl++;
      out.push({ p: `I ${skeleton(t.children ?? [])}`, inline: inl, nesting: 0 });
    } else if (t.type === "fence" || t.type === "code_block")
      out.push({ p: `${t.type} ${t.info}\n${t.content}`, inline: inl, nesting: 1 });
    else if (t.type.startsWith("container_"))
      out.push({ p: `${t.type} ${t.info.trim().split(/\s+/)[0] ?? ""}`, inline: inl, nesting: t.nesting });
    else {
      const attrs = (t.attrs ?? []).filter(([k]) => k !== "id").map(([k, v]) => `${k}=${v}`);
      out.push({
        p: `${t.type} ${t.tag} ${t.nesting} ${t.hidden ? 1 : 0} ${attrs.join(",")}`,
        inline: inl,
        nesting: t.nesting,
      });
    }
  }
  // opening tokens (and code blocks) belong to the inline that follows them
  let next = inl + 1;
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].p.startsWith("I ")) next = out[i].inline;
    else if (out[i].nesting >= 0) out[i].inline = next;
  }
  return out;
}

export type Built = {
  markdown: string;
  /** units that stayed in the original language although they had text */
  untranslated: number;
};

/**
 * The translated page: `translated` holds each unit's translated XML by unit id. Units missing
 * there, or whose translation can't be used, keep the original text.
 */
export function build(seg: Segmented, translated: Map<number, string>): Built {
  const md = new Map<number, string>();
  const { env } = parseWithEnv(seg.src);
  for (const u of seg.units) {
    if (!u.translatable) continue;
    const x = translated.get(u.id);
    if (x === undefined) continue;
    const m = fromXml(x, u);
    if (m === null) continue;
    if (u.kind === "inline") {
      const kids = parseInlineIn(m.split(BR).join("\\\n"), env);
      if (skeleton(kids) !== u.skeleton) continue;
    }
    md.set(u.id, m);
  }
  // the whole page must keep its structure; a unit that changes it goes back to the original
  const want = blockPrint(seg.tokens);
  const byInline = new Map(seg.units.filter((u) => u.kind === "inline").map((u) => [u.inlineNo, u.id]));
  for (let round = 0; round < 50 && md.size; round++) {
    const got = blockPrint(parseWithEnv(assemble(seg, md)).tokens);
    let bad = -1;
    const n = Math.max(want.length, got.length);
    for (let i = 0; i < n; i++) {
      if (want[i]?.p !== got[i]?.p) {
        bad = i;
        break;
      }
    }
    if (bad < 0) break;
    // the unit the first difference belongs to (or the nearest one before it that was replaced)
    let culprit: number | undefined;
    const at = want[Math.min(bad, want.length - 1)]?.inline ?? 0;
    for (let k = at; k >= 0 && culprit === undefined; k--) {
      const id = byInline.get(k);
      if (id !== undefined && md.has(id)) culprit = id;
    }
    // a callout title is on a line of its own: a difference at a container is its title
    const cont = want[bad]?.p.startsWith("container_")
      ? seg.units.find((u) => u.kind === "plain" && md.has(u.id) && u.ranges[0].line === seg.tokens[bad]?.map?.[0])
      : undefined;
    if (cont) culprit = cont.id;
    // a callout title on that line, or whatever is left
    culprit ??= [...md.keys()][0];
    md.delete(culprit);
    if (round === 49) md.clear();
  }
  const total = seg.units.filter((u) => u.translatable).length;
  return { markdown: md.size ? assemble(seg, md) : seg.src, untranslated: total - md.size };
}

/** Plain text of a unit's translated XML (for people: review lists). */
export function xmlText(xml: string): string {
  return decodeXmlText(xml.replace(/<[^>]*>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

/** Plain title units are sent like this too. */
export const plainXml = (s: string) => xmlEsc(s.replace(/\s+/g, " ").trim());
export const plainFromXml = (xml: string) => fromXml(xml, { kind: "plain", ph: [] });
