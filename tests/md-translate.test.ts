import "./setup-env";
import { describe, expect, it } from "vitest";
import { build, segment, xmlText } from "@/lib/md-translate";
import { renderMarkdown } from "@/lib/markdown";

/** A stand-in for the translation service: changes the words, keeps the tags. */
const fake = (xml: string) =>
  xml
    .split(/(<[^>]*>)/)
    .map((p) => (p.startsWith("<") ? p : p.replace(/\p{L}+/gu, (w) => `Ü${w}`)))
    .join("");

function translate(src: string, tr: (xml: string, i: number) => string = fake) {
  const seg = segment(src);
  const map = new Map<number, string>();
  for (const u of seg.units) if (u.translatable) map.set(u.id, tr(u.xml, u.id));
  return { seg, out: build(seg, map) };
}

/** The HTML with words removed: what must not change. */
const shape = (md: string) =>
  renderMarkdown(md)
    .html.replace(/>[^<]*</g, "><")
    .replace(/ id="h-[^"]*"| href="#h-[^"]*"/g, "")
    // abbreviations follow the words (a translation may not use the abbreviated word)
    .replace(/<\/?abbr[^>]*>/g, "");

describe("machine translation of Markdown", () => {
  it("translates paragraphs, headings, lists, tables, quotes, footnotes and callout titles — and keeps their structure", () => {
    const src = [
      "# Getting started",
      "",
      "Read the **manual** and the *notes* before you [begin](https://example.org/a_b).",
      "A second line of the same paragraph with `code_here` and [[setup|the setup page]].",
      "",
      "- first item with ~~old~~ text",
      "- [ ] open task",
      "- [x] done task",
      "  1. nested ordered point",
      "",
      "> quoted text",
      "> over two lines",
      "",
      "| Column | Other |",
      "|:--|--:|",
      "| cell one | cell two |",
      "",
      "Text with a footnote[^1] and ==marked== ++inserted++ H~2~O x^2^ :smile:.",
      "",
      "[^1]: The footnote text.",
      "",
      "::: warning Be careful",
      "Inside the callout.",
      ":::",
      "",
      "```js",
      "const notTranslated = 'keep me';",
      "```",
      "",
      "Term",
      ": Its definition",
      "",
      "Line one with a hard break  ",
      "line two after it.",
    ].join("\n");
    const { seg, out } = translate(src);
    expect(out.untranslated).toBe(0);
    expect(seg.units.filter((u) => u.translatable).length).toBeGreaterThan(15);
    const md = out.markdown;
    expect(shape(md)).toBe(shape(src)); // same structure, links, code, pictures …
    expect(md).toContain("```js\nconst notTranslated = 'keep me';\n```");
    expect(md).toContain("](https://example.org/a_b)");
    expect(md).toContain("`code_here`");
    expect(md).toContain("[[setup|ÜtheÜ ÜsetupÜ ÜpageÜ]]".replace(/Ü(\p{L}+)Ü/gu, "Ü$1"));
    expect(md).toContain("# ÜGetting Üstarted");
    expect(md).toContain("::: warning ÜBe Ücareful");
    expect(md).toContain("- [ ] Üopen Ütask");
    expect(md).toContain("| Ücell Üone | Ücell Ütwo |");
    expect(md).toContain("[^1]: ÜThe Üfootnote Ütext.");
    expect(md).toContain(":smile:");
    expect(md).toMatch(/Ühard Übreak\\\nÜline Ütwo/);
  });

  it("never sends code, addresses or other markup — only words and placeholders", () => {
    const seg = segment(
      'See [the docs](https://ex.org/x?y=1 "Title") and ![a picture](/media/abcdefghijklmnop.png) or <https://auto.example>.',
    );
    const u = seg.units[0];
    expect(u.translatable).toBe(true);
    expect(u.xml).not.toContain("ex.org");
    expect(u.xml).not.toContain("/media/");
    expect(u.xml).not.toContain("auto.example");
    expect(u.xml).toMatch(/^See <t i="0">the docs<\/t> and <x i="1"\/> or <x i="2"\/>\.$/);
  });

  it("falls back to the original for a unit whose translation breaks something", () => {
    const src = "Keep **bold** here.\n\nSecond paragraph.";
    const bad = [
      (x: string) => x.replace(/<\/?t[^>]*>/g, ""), // tags dropped
      (x: string) => x.replace('<t i="0">', '<t i="0"><t i="0">'), // used twice
      (x: string) => x + '<x i="9"/>', // unknown placeholder
      (x: string) => x.replace("<t", "<script>alert(1)</script><t"), // foreign tag
      () => "# Heading now", // would turn a paragraph into a heading? escaped, and still the same structure
    ];
    for (const b of bad.slice(0, 4)) {
      const { out } = translate(src, (x, i) => (i === 0 ? b(x) : fake(x)));
      expect(out.markdown.split("\n\n")[0]).toBe("Keep **bold** here.");
      expect(out.markdown).toContain("ÜSecond Üparagraph.");
      expect(out.untranslated).toBe(1);
    }
    // block markers at the start of a translation are escaped, so the structure stays
    const { out } = translate("Plain words.", () => "# Not a heading");
    expect(out.markdown).toBe("\\# Not a heading");
    expect(shape(out.markdown)).toBe(shape("Plain words."));
    const list = translate("Plain words.", () => "1. not a list");
    expect(list.out.markdown).toBe("1\\. not a list");
  });

  it("escapes markup the translation brings along", () => {
    const { out } = translate(
      "Simple text.",
      () => "Text with *stars*, _underscores_, [brackets](x), `ticks` & &lt;tags&gt; | pipes ~ ^",
    );
    const html = renderMarkdown(out.markdown).html;
    expect(html).not.toMatch(/<em>|<strong>|<a |<code>|<sub>|<sup>/);
    expect(html).toContain("&lt;tags&gt;");
  });

  it("leaves units without words alone and handles empty pages", () => {
    expect(segment("").units).toEqual([]);
    const seg = segment("1234\n\n`only code`\n\n---\n\n![](/media/abcdefghijklmnop.png)");
    expect(seg.units.every((u) => !u.translatable)).toBe(true);
    expect(build(seg, new Map()).markdown).toBe(seg.src);
  });

  it("moves spaces out of emphasis and reads entities", () => {
    const { out } = translate("A **strong** word.", () => 'Ein <t i="0"> starkes </t> Wort &amp; mehr.');
    expect(out.markdown).toBe("Ein **starkes** Wort & mehr.");
    expect(xmlText('Ein <t i="0">starkes</t> Wort &amp; mehr.')).toBe("Ein starkes Wort & mehr.");
  });

  it("does not translate what it can't put back exactly (unusual constructs stay as written)", () => {
    const seg = segment("Text with an inline footnote^[inline note] here.");
    expect(seg.units[0].translatable).toBe(false);
  });
});

describe("machine translation of the built-in pages (every Markdown feature the wiki has)", async () => {
  const { SYSTEM_PAGES } = await import("@/lib/seed");
  for (const [key, sp] of Object.entries(SYSTEM_PAGES))
    for (const lang of ["de", "en"] as const)
      it(`${key} (${lang}): same structure, almost everything translated`, () => {
        const src = sp.versions[lang].content;
        const { seg, out } = translate(src);
        const n = seg.units.filter((u) => u.translatable).length;
        expect(n).toBeGreaterThan(3);
        expect(shape(out.markdown)).toBe(shape(src));
        // what can't be done safely stays as written; that should be rare
        expect(out.untranslated / n).toBeLessThan(0.05);
        // and translating "back" (identity) gives exactly the original
        const same = build(seg, new Map(seg.units.filter((u) => u.translatable).map((u) => [u.id, u.xml])));
        // (line breaks inside a paragraph become spaces: the same for the reader)
        const flat = (h: string) => h.replace(/\s+/g, " ").replace(/> </g, "><");
        expect(flat(renderMarkdown(same.markdown).html)).toBe(flat(renderMarkdown(src).html));
        expect(same.untranslated).toBe(0);
      });
});
