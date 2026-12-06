import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { renderMarkdown } from "./markdown";
import { BASE_URL } from "./config";
import { formatDate, makeT, type Lang, type T } from "./i18n";
import { disposition } from "./download";
import { msg } from "./msg";
import {
  attr,
  elements,
  escHtml,
  find,
  hasClass,
  parseHtmlFragment,
  remove,
  replaceWithHtml,
  serializeNode,
  setAttr,
  textOf,
  type El,
} from "./html-dom";

/*
 * Pages as HTML files that work on their own, offline, in any browser:
 *  - one page: a single file, the page's own pictures inside it (data: URLs), nothing that loads
 *    from anywhere — its own Content-Security-Policy forbids scripts and every connection;
 *  - the whole wiki: a folder of such pages (same layout as the Markdown export) with a table of
 *    contents, the pictures and videos next to them in _media/.
 * The text is the wiki's own rendering (Markdown → sanitised HTML), so nothing in a page can add
 * markup of its own. Videos and embeds (YouTube, Vimeo, external pictures) become plain links.
 * The files carry a few fundus markers, so importing them gives back the same Markdown.
 */

export type HtmlPage = { slug: string; title: string; content: string; rev: number; updated_at: number };

const MEDIA_NAME = /^\/media\/([A-Za-z0-9_-]{16,40}\.(png|jpg|gif|webp|mp4|webm|ogv|mov))$/;
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
/** Pictures inside one file at most (the rest are links to the wiki). */
const INLINE_LIMIT = 40 * 1024 * 1024;

type SiteMode = {
  kind: "site";
  /** path of this file inside the export, e.g. "chapter/page.html" */
  self: string;
  /** where another page is in the export (null: not in it) */
  pathOf: (slug: string) => string | null;
  /** chapters above this page, top first */
  crumbs: { title: string; path: string }[];
  /** sub-pages, in order */
  children: { title: string; path: string }[];
};
type SingleMode = { kind: "single" };
export type HtmlOpts = {
  lang: Lang;
  siteName: string;
  /** printed at the bottom: the page's address in the wiki (or only the wiki's, for a shared link) */
  pageUrl: string;
  /** private pages carry their level, so importing the file keeps them private */
  access?: number;
  mode: SingleMode | SiteMode;
  /**
   * A single file carries its pictures inside: the ones the reader may see, name → file on disk
   * (see mediaFilesFor). Any other picture becomes a link to the wiki.
   */
  files?: Map<string, string>;
};

/** Relative link from one file of the export to another. */
const rel = (from: string, to: string) => path.posix.relative(path.posix.dirname(from), to) || path.posix.basename(to);

const STYLE = `
:root{--bg:#f5f5f5;--panel:#f1f1f1;--ink:#0a0a0a;--ink-2:#646464;--line:#e0e0e0;--accent:#171717;--hl:#fbeeb8;--danger:#c42020;--ok:#1c7c43;--info:#2f6fe4;--warn:#d18b00;--code:#efefef;--syn-kw:#c8264a;--syn-str:#0b4f9c;--syn-num:#0b62c8;--syn-fn:#6a3cbf;--syn-com:#6e7781;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#111111;--panel:#171717;--ink:#ececec;--ink-2:#9e9e9e;--line:#272727;--accent:#fafafa;--hl:#4a3b0f;--danger:#f2827a;--ok:#6fd39b;--info:#6ea2ff;--warn:#f3b43c;--code:#191919;--syn-kw:#ff7b8f;--syn-str:#a5d6ff;--syn-num:#79c0ff;--syn-fn:#d2a8ff;--syn-com:#8b949e}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.75 "Inter","Segoe UI Variable","Segoe UI",system-ui,-apple-system,Roboto,sans-serif;overflow-wrap:break-word;-webkit-font-smoothing:antialiased}
.fd-page{max-width:56.25rem;margin:0 auto;padding:3rem 2rem 3rem}
@media (max-width:40rem){.fd-page{padding:1.5rem 1rem 2rem}}
.fd-site{font-size:.875rem;color:var(--ink-2);margin:0 0 .75rem;display:flex;flex-wrap:wrap;gap:.375rem}
.fd-site a{color:inherit;text-decoration:none}
.fd-title{font-size:1.75rem;line-height:1.25;margin:0;font-weight:600;letter-spacing:-.02em}
.fd-meta{color:var(--ink-2);font-size:1rem;margin:.5rem 0 2rem;padding-bottom:1.5rem;border-bottom:1px solid var(--line)}
.fd-foot{margin-top:3rem;padding-top:1rem;border-top:1px solid var(--line);color:var(--ink-2);font-size:.8125rem}
.fd-foot a{color:inherit}
.fd-children{margin-top:2.5rem}
.fd-children h2{font-size:1.125rem;font-weight:600}
a{color:var(--ink);font-weight:500;text-decoration:underline;text-decoration-color:var(--accent);text-decoration-thickness:1.5px;text-underline-offset:3.5px}
.md{color:color-mix(in oklab,var(--ink) 90%,transparent)}
.md h1,.md h2,.md h3,.md h4{color:var(--ink);font-weight:600;letter-spacing:-.015em}
.md h1{font-size:1.875rem;line-height:1.2;margin:2em 0 .8em}.md h2{font-size:1.5rem;line-height:1.33;margin:2em 0 .75em}.md h3{font-size:1.25rem;line-height:1.6;margin:1.6em 0 .6em}.md h4{font-size:1rem;margin:1.5em 0 .5em}
.md>:first-child{margin-top:0}
.md p,.md ul,.md ol,.md dl,.md details{margin:1.25em 0}
.md li{margin:.5em 0}.md li::marker{color:var(--ink-2)}
.md img{max-width:100%;height:auto;border-radius:.5rem}
.md figure{margin:1.25rem 0}
.md figcaption{color:var(--ink-2);font-size:.875rem;margin-top:.3rem}
.md video{max-width:100%;border-radius:.5rem;background:#000}
.md blockquote{margin:1.6em 0;padding:0 0 0 1em;border-left:.25rem solid var(--line);color:var(--ink)}
.md code{font-family:"JetBrains Mono",ui-monospace,"SF Mono",Menlo,Consolas,monospace;font-size:.8125em;background:var(--code);border:1px solid var(--line);padding:.15em .3em;border-radius:.3rem}
.md pre{background:var(--panel);border:1px solid var(--line);padding:.875rem 1rem;border-radius:.75rem;overflow:auto;line-height:1.7;font-size:.8125rem;margin:1.25rem 0}
.md pre code{background:none;border:0;padding:0;font-size:inherit}
.md table{display:block;width:max-content;max-width:100%;overflow-x:auto;border-collapse:separate;border-spacing:0;border:1px solid var(--line);border-radius:.5rem;background:var(--panel);font-size:.875rem;margin:1.5rem 0}
.md th,.md td{border-left:1px solid var(--line);border-bottom:1px solid var(--line);padding:.6rem .75rem;text-align:left}
.md :is(th,td):first-child{border-left:0}.md tr:last-child>td{border-bottom:0}
.md th{background:var(--code);font-weight:500}
.md hr{border:0;border-top:1px solid var(--line);margin:3em 0}
.md mark{background:var(--hl);color:inherit;padding:0 .15em;border-radius:.2em}
.md ul.contains-task-list{list-style:none;padding-left:1.2rem}
.md .task-list-item-checkbox{margin:0 .45rem 0 -1.25rem}
.md details{border:1px solid var(--line);border-radius:.75rem;padding:.6rem 1rem;background:var(--panel)}
.md summary{cursor:pointer;font-weight:500}
.md dt{font-weight:600;margin-top:1.25em}.md dd{margin:.5em 0 0;padding-left:1.625em}
.md .footnotes{font-size:.875rem;color:var(--ink-2)}
.md abbr[title]{text-decoration:underline dotted}
.callout{--c:var(--info);position:relative;margin:1.25rem 0;padding:.75rem .875rem .75rem 1.5rem;border:1px solid var(--line);border-radius:.75rem;background:var(--panel);font-size:.875rem;line-height:1.6;color:var(--ink-2)}
.callout::before{content:"";position:absolute;left:.5rem;top:.75rem;bottom:.75rem;width:2px;border-radius:2px;background:color-mix(in oklab,var(--c) 50%,transparent)}
.callout>:first-child{margin-top:0}.callout>:last-child{margin-bottom:0}
.callout-title{font-weight:500;color:var(--ink);margin:0 0 .25rem}
.callout-tip{--c:var(--ok)}.callout-warning{--c:var(--warn)}.callout-danger{--c:var(--danger)}
.fd-embed a::before{content:"\\25B6\\FE0E\\00A0";font-size:.85em}
.fd-embed .fd-host{color:var(--ink-2);font-size:.85rem}
.hljs-keyword,.hljs-selector-tag,.hljs-literal,.hljs-doctag{color:var(--syn-kw)}
.hljs-string,.hljs-regexp,.hljs-addition{color:var(--syn-str)}
.hljs-number,.hljs-attr,.hljs-attribute,.hljs-variable,.hljs-template-variable,.hljs-symbol,.hljs-built_in{color:var(--syn-num)}
.hljs-title,.hljs-section,.hljs-name,.hljs-type{color:var(--syn-fn)}
.hljs-comment,.hljs-quote,.hljs-meta{color:var(--syn-com)}
.hljs-deletion{color:var(--danger)}
.fd-toc ul{list-style:none;padding-left:1.1rem;margin:.2rem 0}
.fd-toc>ul{padding-left:0}
.fd-toc li{margin:.25rem 0}
@media print{body{background:#fff;color:#000}.fd-page{margin:0;padding:0;max-width:none}.md pre{white-space:pre-wrap}a{color:inherit}}
`.trim();

/** One complete document around a body. */
function documentHtml(o: {
  lang: Lang;
  title: string;
  siteName: string;
  csp: string;
  meta: Record<string, string>;
  body: string;
}): string {
  const metas = Object.entries(o.meta)
    .map(([k, v]) => `<meta name="${escHtml(k)}" content="${escHtml(v)}">`)
    .join("\n");
  return `<!DOCTYPE html>
<html lang="${o.lang}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escHtml(o.csp)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="generator" content="Fundus">
${metas}
<title>${escHtml(o.title)} · ${escHtml(o.siteName)}</title>
<style>${STYLE}</style>
</head>
<body>
${o.body}
</body>
</html>
`;
}

/**
 * No scripts, no frames, no forms, nothing fetched: a single file shows only what is inside it.
 * (frame-ancestors only works as a header — the download carries it there.)
 */
const CSP_SINGLE = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
/** The folder export: the same, except that pictures and videos come from the files next to the page. */
const CSP_SITE =
  "default-src 'none'; img-src 'self' data: file:; media-src 'self' file:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

const ACCESS_NAME: Record<number, string> = { 1: "admins", 2: "owner" };

/**
 * The page's rendered HTML, made fit for a file: copy buttons and permalink marks go, embeds and
 * videos become links, links into the wiki point at the wiki (one file) or at the other files (folder),
 * pictures are put inside (one file) or next to it (folder).
 */
function transform(html: string, opts: HtmlOpts, t: T): string {
  const frag = parseHtmlFragment(html);
  // still part of the page (not inside something that was replaced already)
  const attached = (el: El) => {
    let n: El | typeof frag | null = el;
    while (n && n !== frag) n = (n as El).parentNode as El | null;
    return n === frag;
  };
  const site = opts.mode.kind === "site" ? opts.mode : null;
  let inlined = 0;
  const wikiHref = (href: string): string => {
    const m = /^\/w\/([a-z0-9-]{1,80})(#.*)?$/.exec(href);
    if (m && site) {
      const to = site.pathOf(m[1]);
      if (to) return rel(site.self, to) + (m[2] ?? "");
    }
    const media = MEDIA_NAME.exec(href.split("#")[0]);
    if (media && site) return rel(site.self, `_media/${media[1]}`);
    return href.startsWith("/") && !href.startsWith("//") ? BASE_URL + href : href;
  };
  const embedLink = (href: string, title: string, kind: string, host?: string) =>
    `<p class="fd-embed"><a href="${escHtml(href)}" data-fd-embed="${kind}" data-fd-title="${escHtml(title)}">${escHtml(
      title || (kind === "image" ? t(msg("External image")) : t(msg("Watch video"))),
    )}</a>${host ? ` <span class="fd-host">${escHtml(host)}</span>` : ""}</p>`;

  for (const el of [...elements(frag)]) {
    if (!attached(el)) continue;
    const tag = el.tagName;
    if (tag === "button") remove(el);
    else if (tag === "a" && hasClass(el, "anchor")) remove(el);
    else if (tag === "div" && hasClass(el, "media-tools")) remove(el);
    else if (tag === "div" && hasClass(el, "embed")) {
      const kind = attr(el, "data-embed");
      const title = textOf(find(el, (e) => hasClass(e, "embed-title")) ?? el).trim();
      if (kind === "image") {
        const src = attr(el, "data-src") ?? "";
        const alt = attr(el, "data-alt") ?? "";
        let host = "";
        try {
          host = new URL(src).hostname;
        } catch {
          /* checked when the page was rendered */
        }
        replaceWithHtml(el, embedLink(src, alt, "image", host));
      } else {
        const open = find(el, (e) => e.tagName === "a" && hasClass(e, "embed-open"));
        const href = open ? (attr(open, "href") ?? "") : "";
        const provider = kind === "vimeo" ? "Vimeo" : "YouTube";
        const own = title === t(msg("Video on {provider}"), { provider }) ? "" : title;
        replaceWithHtml(el, embedLink(href, own, kind === "vimeo" ? "vimeo" : "youtube", provider));
      }
    } else if (tag === "a" && hasClass(el, "video-link")) {
      const href = attr(el, "href") ?? "";
      const title = textOf(find(el, (e) => e.tagName === "strong") ?? el).trim();
      const own = title === t(msg("Watch video")) ? "" : title;
      let host = "";
      try {
        host = new URL(href).hostname;
      } catch {
        /* checked when the page was rendered */
      }
      replaceWithHtml(el, embedLink(href, own, "link", host));
    } else if (tag === "figure" && hasClass(el, "media-video")) {
      const video = find(el, (e) => e.tagName === "video");
      const src = video ? (attr(video, "src") ?? "") : "";
      const cap = find(el, (e) => e.tagName === "figcaption");
      const title = cap ? textOf(cap).trim() : "";
      const local = MEDIA_NAME.exec(src);
      if (site && local)
        replaceWithHtml(
          el,
          `<figure class="fd-video"><video controls preload="none" src="${escHtml(rel(site.self, `_media/${local[1]}`))}" data-fd-embed="video" data-fd-title="${escHtml(title)}"></video>${
            title ? `<figcaption>${escHtml(title)}</figcaption>` : ""
          }</figure>`,
        );
      else replaceWithHtml(el, embedLink(local ? BASE_URL + src : src, title, "video"));
    } else if (tag === "img") {
      const src = attr(el, "src") ?? "";
      for (const a of ["loading", "decoding", "referrerpolicy"]) el.attrs = el.attrs.filter((x) => x.name !== a);
      const m = MEDIA_NAME.exec(src);
      if (!m) continue; // only the wiki's own pictures are local; others became links above
      if (site) {
        setAttr(el, "src", rel(site.self, `_media/${m[1]}`));
        continue;
      }
      const file = opts.files?.get(m[1]);
      let data: Buffer | null = null;
      try {
        if (!file) throw new Error("not for this reader, or gone");
        const size = statSync(file).size;
        if (MIME[m[2]] && inlined + size <= INLINE_LIMIT) data = readFileSync(file);
      } catch {
        /* missing file */
      }
      if (data) {
        inlined += data.length;
        setAttr(el, "src", `data:${MIME[m[2]]};base64,${data.toString("base64")}`);
      } else {
        // too many pictures for one file, or gone: a link to it in the wiki instead
        const alt = attr(el, "alt") ?? "";
        replaceWithHtml(
          el,
          `<a href="${escHtml(BASE_URL + src)}">${escHtml(alt || t(msg("Picture in the wiki")))}</a>`,
        );
      }
    } else if (tag === "a") {
      const href = attr(el, "href");
      if (href && !href.startsWith("#")) setAttr(el, "href", wikiHref(href));
      // links open where the reader clicked them; no "new tab" from a file
      el.attrs = el.attrs.filter((x) => x.name !== "target");
    }
  }
  return serializeNode(frag);
}

/** One page as a complete HTML document. */
export function pageHtml(page: HtmlPage, opts: HtmlOpts): string {
  const t = makeT(opts.lang);
  const { html } = renderMarkdown(page.content, { lang: opts.lang, autoloadExternal: false, privacyHref: null });
  const body = transform(html, opts, t);
  const site = opts.mode.kind === "site" ? opts.mode : null;
  const crumbs = site
    ? `<nav class="fd-site" aria-label="${escHtml(t("Pages"))}"><a href="${escHtml(rel(site.self, "index.html"))}">${escHtml(
        opts.siteName,
      )}</a>${site.crumbs.map((c) => ` › <a href="${escHtml(rel(site.self, c.path))}">${escHtml(c.title)}</a>`).join("")}</nav>`
    : `<p class="fd-site">${escHtml(opts.siteName)}</p>`;
  const children =
    site && site.children.length
      ? `<section class="fd-children"><h2>${escHtml(t("In this chapter"))}</h2><ul>${site.children
          .map((c) => `<li><a href="${escHtml(rel(site.self, c.path))}">${escHtml(c.title)}</a></li>`)
          .join("")}</ul></section>`
      : "";
  const meta: Record<string, string> = { "fundus:slug": page.slug };
  if (opts.access && ACCESS_NAME[opts.access]) meta["fundus:access"] = ACCESS_NAME[opts.access];
  return documentHtml({
    lang: opts.lang,
    title: page.title,
    siteName: opts.siteName,
    csp: site ? CSP_SITE : CSP_SINGLE,
    meta,
    body: `<div class="fd-page fd-doc">
<header>${crumbs}
<h1 class="fd-title">${escHtml(page.title)}</h1>
<p class="fd-meta">${escHtml(t("Updated {date}", { date: formatDate(page.updated_at, opts.lang) }))} · ${escHtml(
      t("version {n}", { n: String(page.rev) }),
    )}</p>
</header>
<main class="md fd-content">
${body}
</main>
${children}
<footer class="fd-foot"><a href="${escHtml(opts.pageUrl)}">${escHtml(opts.pageUrl)}</a></footer>
</div>`,
  });
}

type TocNode = { title: string; path: string; children: TocNode[] };

/** The folder export's start page: every page, as the menu shows them. */
export function siteIndexHtml(tree: TocNode[], opts: { lang: Lang; siteName: string; exportedAt: number }): string {
  const t = makeT(opts.lang);
  const list = (nodes: TocNode[]): string =>
    nodes.length
      ? `<ul>${nodes
          .map((n) => `<li><a href="${escHtml(n.path)}">${escHtml(n.title)}</a>${list(n.children)}</li>`)
          .join("")}</ul>`
      : "";
  return documentHtml({
    lang: opts.lang,
    title: t("Contents"),
    siteName: opts.siteName,
    csp: CSP_SITE,
    meta: { "fundus:role": "index" },
    body: `<div class="fd-page fd-doc">
<header><p class="fd-site">${escHtml(opts.siteName)}</p>
<h1 class="fd-title">${escHtml(t("Contents"))}</h1>
<p class="fd-meta">${escHtml(t("Exported {date}", { date: formatDate(opts.exportedAt, opts.lang) }))}</p></header>
<main class="fd-toc">${list(tree) || `<p>${escHtml(t("No pages yet."))}</p>`}</main>
<footer class="fd-foot"><a href="${escHtml(BASE_URL)}">${escHtml(BASE_URL)}</a></footer>
</div>`,
  });
}

/** A page as an HTML download. */
export function htmlResponse(page: HtmlPage, opts: Omit<HtmlOpts, "mode">): Response {
  const body = Buffer.from(pageHtml(page, { ...opts, mode: { kind: "single" } }), "utf8");
  return new Response(new Uint8Array(body), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": disposition(page.title, "html"),
      "Content-Length": String(body.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      // should a browser show it instead of saving it: a sealed document, never part of the wiki's origin
      "Content-Security-Policy":
        "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
    },
  });
}
