import "./setup-env";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { strToU8, unzipSync, zipSync } from "fflate";
import * as auth from "@/lib/auth";
import { db } from "./pg";
import { createPage, getPage } from "@/lib/pages";
import { mediaPath, storeUpload } from "@/lib/media";
import { exportWikiZip, importArchive } from "@/lib/transfer";
import { decodeHtml, escText, HTML_LIMITS, htmlToMarkdown } from "@/lib/html-import";
import { pageHtml } from "@/lib/html-export";
import { renderMarkdown } from "@/lib/markdown";
import { SYSTEM_PAGES } from "@/lib/seed";
import { BASE_URL } from "@/lib/config";

const PW = "amber-quill-lantern-47";
const dir = () => process.env.WIKI_DATA_DIR!;
const fx = (n: string) => readFileSync(path.join(import.meta.dirname, "fixtures", n));
const tmp = (name: string, data: Uint8Array | string) => {
  const p = path.join(dir(), name);
  writeFileSync(p, data);
  return p;
};
const toBuf = async (s: ReadableStream<Uint8Array>) => {
  const r = s.getReader();
  const parts: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    parts.push(value);
  }
  return Buffer.concat(parts);
};
const stream = (b: Buffer) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new Uint8Array(b));
      c.close();
    },
  });
const single = (title: string, content: string, lang: "de" | "en" = "de", files?: Map<string, string>) =>
  pageHtml(
    { slug: "seite", title, content, rev: 3, updated_at: 1_790_000_000 },
    { lang, siteName: "Fundus", pageUrl: `${BASE_URL}/w/seite`, mode: { kind: "single" }, files },
  );
/** What a reader sees: the rendered HTML, line breaks inside paragraphs counted as spaces. */
const view = (md: string) => renderMarkdown(md, { lang: "de" }).html.replace(/\n(?=[^<])/g, " ");

describe("HTML export", () => {
  it("a single page is one sealed file: no scripts, nothing loaded, pictures inside", async () => {
    await auth.setupAdmin((await auth.ensureSetupToken())!, "chef", "chef@example.com", PW, null);
    const uid = Number((await db().prepare("SELECT id FROM users WHERE username = 'chef'").get())!.id);
    const m = await storeUpload(stream(fx("meta.png")), 0, "plan.png", uid);
    const html = single(
      "Plan <script>alert(1)</script>",
      [
        `![Plan](/media/${m.name})`,
        "@[Vortrag](https://www.youtube.com/watch?v=dQw4w9WgXcQ)",
        "@[Clip](/media/abcdefghijklmnop1234.mp4)",
        "![Fremd](https://evil.example/track.png)",
        "[[Andere Seite]] [anker](#h-x) [extern](https://example.org)",
        "```js\nlet a = 1;\n```",
        "<script>alert(2)</script> <img src=x onerror=alert(3)>",
      ].join("\n\n"),
      "de",
      new Map([[m.name, mediaPath(m)]]),
    );
    expect(html).toMatch(/^<!DOCTYPE html>/);
    expect(html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; img-src data:; style-src &#39;unsafe-inline&#39;; base-uri &#39;none&#39;; form-action &#39;none&#39;`,
    );
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<[^>]*\son\w+=/i);
    expect(html).not.toMatch(/<iframe|<button|<video/i);
    expect(html).toContain("Plan &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toMatch(/<img src="data:image\/png;base64,[A-Za-z0-9+/=]+" alt="Plan">/);
    expect(html).not.toContain(`src="/media/`);
    expect(html).toContain('data-fd-embed="youtube"');
    expect(html).toContain('href="https://evil.example/track.png" data-fd-embed="image"');
    expect(html).not.toContain('src="https://evil.example');
    expect(html).toContain(`href="${BASE_URL}/w/andere-seite"`);
    expect(html).toContain(`href="${BASE_URL}/media/abcdefghijklmnop1234.mp4" data-fd-embed="video"`);
    expect(html).toContain('href="#h-x"');
    expect(html).toContain('<span class="hljs-keyword">let</span>');
    expect(html).not.toContain("Copy code");
    expect(html).not.toContain('target="_blank"');
    // a picture the reader may not see (not handed over) stays out of the file: a link to the wiki
    const without = single("Plan", `![Plan](/media/${m.name})`);
    expect(without).not.toContain("data:image/png");
    expect(without).not.toContain(`src="/media/`);
  });

  it("the folder export: every page as a file, a table of contents, files next to them; private pages kept private", async () => {
    const uid = Number((await db().prepare("SELECT id FROM users WHERE username = 'chef'").get())!.id);
    const m = await storeUpload(stream(fx("exif.jpg")), 0, "foto.jpg", uid);
    const ch = await createPage({ level: 2, title: "Einsatz", content: "Kapitel.", parentId: null, userId: uid });
    await createPage({
      level: 2,
      title: "Funk",
      content: `Siehe [[Einsatz]] und [Notruf](/w/notruf#h-ablauf).\n\n![Foto](/media/${m.name})`,
      parentId: ch.id,
      userId: uid,
    });
    await createPage({ level: 2, title: "Notruf", content: "## Ablauf\n\n1. Ruhe", parentId: ch.id, userId: uid });
    await createPage({ level: 2, title: "Index", content: "Eine Seite namens index.", parentId: null, userId: uid });
    await createPage({ level: 2, title: "Vorstand", content: "Geheim.", parentId: null, userId: uid, access: 2 });
    const files = unzipSync(new Uint8Array(await toBuf(exportWikiZip(2, "html", { lang: "de", siteName: "Fundus" }))));
    const names = Object.keys(files).sort();
    expect(names).toEqual(
      expect.arrayContaining([
        "index.html",
        "einsatz/index.html",
        "einsatz/funk.html",
        "einsatz/notruf.html",
        "index/index.html",
        "vorstand.html",
        "plan.html".replace("plan", "markdown-guide"),
        `_media/${m.name}`,
        "fundus.json",
      ]),
    );
    const text = (n: string) => new TextDecoder().decode(files[n]);
    expect(text("index.html")).toContain('<meta name="fundus:role" content="index">');
    expect(text("index.html")).toContain('href="einsatz/funk.html"');
    const funk = text("einsatz/funk.html");
    expect(funk).toContain(`src="../_media/${m.name}"`);
    expect(funk).toContain('href="index.html"'); // [[Einsatz]] → its own index.html in the same folder
    expect(funk).toContain('href="notruf.html#h-ablauf"');
    expect(funk).toContain('href="../index.html"'); // back to the contents
    expect(text("einsatz/index.html")).toContain('href="funk.html"'); // "in this chapter"
    expect(text("vorstand.html")).toContain('<meta name="fundus:access" content="owner">');
    // what an administrator exports leaves out what only the owner may see
    const adminFiles = unzipSync(
      new Uint8Array(await toBuf(exportWikiZip(1, "html", { lang: "de", siteName: "Fundus" }))),
    );
    expect(Object.keys(adminFiles)).not.toContain("vorstand.html");
    expect(new TextDecoder().decode(adminFiles["index.html"])).not.toContain("Vorstand");

    // …and comes back as the same pages (into an emptied wiki)
    const zipBuf = Buffer.from(zipSync(files));
    await db().prepare("DELETE FROM pages").run();
    const r = await importArchive(tmp("rt-html.zip", zipBuf), { apply: true, conflict: "skip", userId: uid, level: 2 });
    expect(r.warnings).toEqual([]);
    expect(r.created).toBe(7);
    const f = (await getPage("funk"))!;
    expect((await getPage("einsatz"))!.id).toBe(f.parent_id);
    expect(f.title).toBe("Funk");
    expect(f.content).toBe(
      `Siehe [Einsatz](/w/einsatz) und [Notruf](/w/notruf#h-ablauf).\n\n![Foto](/media/${m.name})\n`,
    );
    expect((await getPage("index"))!.content).toBe("Eine Seite namens index.\n");
    expect((await getPage("vorstand"))!.access).toBe(2);
    expect((await getPage("notruf"))!.content).toBe("## Ablauf\n\n1. Ruhe\n");
  });
});

describe("HTML import", () => {
  it("the Markdown guide comes back as the same page (export → import)", () => {
    for (const lang of ["de", "en"] as const) {
      const g = SYSTEM_PAGES["markdown-guide"].versions[lang];
      const r = htmlToMarkdown(single(g.title, g.content, lang));
      expect(r.title).toBe(g.title);
      expect(view(r.markdown)).toBe(view(g.content));
    }
  });

  it("only our own files carry over slug and access", () => {
    const html = single("Vorstand", "Geheim.", "de");
    expect(html).toContain('<meta name="generator" content="Fundus">');
    expect(htmlToMarkdown(html).slug).toBe("seite");
    // someone else's file with our markers but another generator is just HTML
    const foreign = htmlToMarkdown(html.replace('content="Fundus"', 'content="Other"'));
    expect(foreign.slug).toBeNull();
  });

  it("text stays text: nothing in it becomes markup, links or embeds", () => {
    // (an address in the text becomes a link, as everywhere in the wiki — nothing else does)
    const nasty = "*a* _b_ `c` [d](e) ![f](g) <h> | i ~j~ ^k^ ==l== ++m++ -- n :smile: &amp; @[o](p) [[q]] \\r";
    const md = escText(nasty);
    const html = renderMarkdown(md).html;
    expect(html).toBe(`<p>${nasty.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>\n`);
    for (const line of ["# h", "> q", "- l", "+ l", "1. n", "2024) n", "::: tip", ": d", "= =", "---", "***"]) {
      const r = htmlToMarkdown(`<p>${line.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>`);
      expect(renderMarkdown(r.markdown).html).toBe(`<p>${line.replace(/>/g, "&gt;")}</p>\n`);
    }
  });

  it("hostile HTML: scripts, handlers, dangerous links and foreign frames don't survive", () => {
    const r =
      htmlToMarkdown(`<!doctype html><html><head><base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example">
      <script>alert(1)</script><style>p{color:red}</style></head><body>
      <p onclick="alert(2)">Text <a href="javascript:alert(3)">js</a> <a href="JaVaScRiPt:alert(4)">js2</a>
      <a href="data:text/html,<script>alert(5)</script>">data</a> <a href="vbscript:x">vb</a> <a href="//evil.example/x">proto</a>
      <a href="https://user:pw@evil.example">creds</a> <a href="/etc/passwd">rel</a> <a href="https://ok.example/a b">ok</a></p>
      <img src="x" onerror="alert(6)"><img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="><img src="javascript:alert(7)">
      <iframe src="https://evil.example/frame"></iframe><object data="x.swf"></object><svg><script>alert(8)</script></svg>
      <form action="https://evil.example"><input name=pw value=secret><button>Send</button></form>
      <template><p>hidden template</p></template><noscript><p>noscript</p></noscript><p hidden>hidden</p>
      </body></html>`);
    const html = renderMarkdown(r.markdown).html;
    expect(html).not.toMatch(/<script|on\w+=|javascript:|vbscript:|data:text|swf|<iframe|<form|<input name/i);
    expect(r.markdown).not.toMatch(/alert\(|secret|hidden template|noscript|color:red/);
    expect(r.markdown).toContain("[ok](https://ok.example/a%20b)");
    expect(r.markdown).toContain("[evil.example/frame]".replace("[", "[https://")); // a frame → a plain link
    expect(r.markdown).not.toContain("user:pw");
    expect(r.warnings.join(" ")).toMatch(/SVG/);
  });

  it("Word, Google Docs and other editors: formatting, lists, tables, task lists, charsets", () => {
    const word = Buffer.concat([
      Buffer.from('<html><head><meta http-equiv=Content-Type content="text/html; charset=windows-1252"></head><body>'),
      Buffer.from([0x3c, 0x70, 0x3e, 0x47, 0x72, 0xfc, 0xdf, 0x65, 0x3c, 0x2f, 0x70, 0x3e]), // <p>Grüße</p>
      Buffer.from(
        '<p class=MsoNormal><b>Fett</b> und <span style="font-style:italic">kursiv</span><o:p></o:p></p></body></html>',
      ),
    ]);
    const w = htmlToMarkdown(decodeHtml(word));
    expect(w.markdown).toBe("Grüße\n\n**Fett** und *kursiv*\n");
    const gdocs = htmlToMarkdown(
      '<html><head><style>.c1{font-weight:700}.c2{font-style:italic}.c3{text-decoration:line-through}</style></head><body><p><span class="c1">B</span> <span class="c2">I</span> <span class="c3">S</span></p><ol start="3"><li>drei</li><li>vier<ul><li>tief</li></ul></li></ol><table><tr><td>a</td><td>b|c</td></tr><tr><td colspan=2>breit</td></tr></table><ul><li><input type="checkbox" checked> erledigt</li><li><input type="checkbox"> offen</li></ul></body></html>',
    );
    expect(gdocs.markdown).toBe(
      "**B** *I* ~~S~~\n\n3. drei\n4. vier\n   - tief\n\n| a | b\\|c |\n| --- | --- |\n| breit |  |\n\n- [x] erledigt\n- [ ] offen\n",
    );
    expect(decodeHtml(Buffer.from([0xef, 0xbb, 0xbf, 0x41]))).toBe("A");
    expect(decodeHtml(Buffer.from([0xff, 0xfe, 0x41, 0x00]))).toBe("A");
    expect(() => decodeHtml(Buffer.from([0x41, 0x00, 0x42]))).toThrow();
    // the first heading is the title (and not repeated in the text); else <title>
    expect(htmlToMarkdown("<title>T</title><h1>Überschrift</h1><p>x</p>")).toMatchObject({
      title: "Überschrift",
      markdown: "x\n",
    });
    expect(htmlToMarkdown("<title>Nur Titel</title><p>x</p>").title).toBe("Nur Titel");
  });

  it("pictures inside the file come back as bytes; limits hold", () => {
    const png = fx("meta.png").toString("base64");
    const r = htmlToMarkdown(`<p><img alt="a]b" src="data:image/png;base64,${png}"></p>`);
    expect(r.images.size).toBe(1);
    const [name, img] = [...r.images][0];
    expect(r.markdown).toBe(`![a\\]b](/media/${name})\n`);
    expect(img.data.equals(fx("meta.png"))).toBe(true);
    const many = htmlToMarkdown(
      Array.from({ length: HTML_LIMITS.images + 5 }, () => `<img src="data:image/png;base64,${png}">`).join(""),
    );
    expect(many.images.size).toBe(HTML_LIMITS.images);
    expect(many.warnings.length).toBe(1);
    expect(() => htmlToMarkdown("x".repeat(HTML_LIMITS.file + 1))).toThrow(/too large/);
    expect(() => htmlToMarkdown("<b>".repeat(HTML_LIMITS.nodes + 1))).toThrow(/too complex/);
  });

  it("deep or broken nesting stays fast and never overflows the stack", () => {
    for (const html of [
      "<div>".repeat(50_000) + "tief" + "</div>".repeat(50_000),
      "<span>".repeat(50_000) + "tief",
      "<ul><li>".repeat(20_000) + "tief",
      "<table><tr><td>".repeat(5_000) + "tief",
      "<b><i>".repeat(30_000) + "x" + "</b>".repeat(30_000),
      "<p>" + "<a href='https://x.org'>a".repeat(20_000),
    ]) {
      const t0 = Date.now();
      const r = htmlToMarkdown(html);
      expect(r.markdown).toContain(html.includes("tief") ? "tief" : "x");
      expect(Date.now() - t0).toBeLessThan(8000);
    }
  });

  it("archives: pages link to each other, pictures next to them come along, nothing outside the archive", async () => {
    const uid = Number((await db().prepare("SELECT id FROM users WHERE username = 'chef'").get())!.id);
    const png = fx("meta.png");
    const z = zipSync({
      "Handbuch/index.html": strToU8(
        '<h1>Handbuch</h1><p><a href="kapitel%20eins.html#x">eins</a> <a href="../../etc/passwd">raus</a> <img src="bilder/plan.png" alt="Plan"> <img src="/abs.png"> <img src="../../../x.png"></p>',
      ),
      "Handbuch/kapitel eins.html": strToU8(
        `<html><head><title>Kapitel 1</title></head><body><p>Text <img src="data:image/png;base64,${png.toString("base64")}"></p></body></html>`,
      ),
      "Handbuch/bilder/plan.png": png,
      "Handbuch/bilder/unused.png": png,
    });
    const prev = await importArchive(tmp("hb.zip", z), { apply: false, conflict: "copy", userId: uid, level: 2 });
    expect(prev.pages.map((p) => p.title)).toEqual(["Handbuch", "Kapitel 1"]);
    expect(prev.media).toBe(2); // the picture the page uses and the one inside the file — not the unused one
    const r = await importArchive(tmp("hb.zip", z), { apply: true, conflict: "copy", userId: uid, level: 2 });
    expect(r.created).toBe(2);
    const hb = (await getPage("handbuch"))!;
    const k1 = (await getPage("kapitel-eins"))!;
    expect(k1.parent_id).toBe(hb.id);
    expect(hb.content).toMatch(/^\[eins\]\(\/w\/kapitel-eins#x\) raus !\[Plan\]\(\/media\/[\w-]{20,}\.png\)\s*\n$/);
    const pic = /\/media\/([\w-]+\.png)/.exec(k1.content)![1];
    // the imported picture went into the folder of the page that shows it
    expect(existsSync(path.join(dir(), "media", "pages", k1.folder, pic))).toBe(true);
    expect(existsSync(path.join(dir(), "media", pic))).toBe(false);
    expect((await db().prepare("SELECT folder FROM media WHERE name = ?").get(pic))!.folder).toBe(k1.folder);
    expect(r.warnings.join("\n")).toMatch(/only refers to/);
  });
});
