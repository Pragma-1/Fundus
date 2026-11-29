import "./setup-env";
import { it } from "vitest";
import { parseFragment } from "parse5";
import { renderMarkdown } from "@/lib/markdown";

const ALLOWED = new Set(
  "h1 h2 h3 h4 h5 h6 p br hr strong em del s ins mark sub sup code pre blockquote ul ol li dl dt dd table thead tbody tr th td a img input abbr section div span details summary figure figcaption video button".split(
    " ",
  ),
);
type N = { nodeName: string; tagName?: string; attrs?: { name: string; value: string }[]; childNodes?: N[] };
function check(html: string, src: string) {
  const bad: string[] = [];
  const walk = (n: N) => {
    if (n.tagName) {
      if (!ALLOWED.has(n.tagName)) bad.push(`tag ${n.tagName}`);
      for (const a of n.attrs ?? []) {
        const v = a.value.replace(/[\u0000- \u007f- ]/g, "").toLowerCase();
        if (a.name.startsWith("on")) bad.push(`attr ${a.name}`);
        if (a.name === "style" && !/^text-align:(left|right|center);?$/.test(v)) bad.push(`style ${a.value}`);
        if (["href", "src", "data-src", "action", "formaction", "poster", "xlink:href"].includes(a.name)) {
          let proto = "";
          try {
            proto = new URL(a.value, "https://wiki.example/w/page").protocol;
          } catch {
            proto = "https:"; // not a URL a browser follows
          }
          if (!["https:", "http:", "mailto:"].includes(proto)) bad.push(`${a.name}=${a.value}`);
          if (/^\s*\/\//.test(a.value) || /^\s*\/\\/.test(a.value)) bad.push(`protocol-relative ${a.value}`);
        }
        if (a.name === "srcdoc" || a.name === "srcset") bad.push(a.name);
      }
    }
    for (const c of n.childNodes ?? []) walk(c);
  };
  walk(parseFragment(html) as unknown as N);
  if (bad.length)
    throw new Error(`${bad.join(", ")}\nSRC: ${JSON.stringify(src).slice(0, 300)}\nHTML: ${html.slice(0, 500)}`);
}
const VEC = [
  "javascript:alert(1)",
  "JaVaScRiPt:alert(1)",
  "java\tscript:alert(1)",
  "java&#x09;script:alert(1)",
  "&#106;avascript:alert(1)",
  "jav&#x61;script:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "vbscript:msgbox(1)",
  " javascript:alert(1)",
  " javascript:alert(1)",
  "//evil.example",
  "/\\evil.example",
  "\\\\evil.example",
  'https://x.org/"onmouseover=alert(1)//',
  "https://x.org/'><script>alert(1)</script>",
  '#"><img src=x onerror=alert(1)>',
  'mailto:a@b.c?subject="><script>',
  "data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+",
  "file:///etc/passwd",
  "%6Aavascript:alert(1)",
];
const TPL = [
  (v: string) => `[x](${v})`,
  (v: string) => `[x](<${v}>)`,
  (v: string) => `![x](${v})`,
  (v: string) => `<${v}>`,
  (v: string) => `[x][r]\n\n[r]: ${v}`,
  (v: string) => `@[t](${v})`,
  (v: string) => `@[${v}](https://www.youtube.com/watch?v=dQw4w9WgXcQ)`,
  (v: string) => `[[${v}]]`,
  (v: string) => `[[a|${v}]]`,
  (v: string) => `*[HTML]: ${v}\n\nHTML`,
  (v: string) => `::: info ${v}\nx\n:::`,
  (v: string) => `::: details ${v}\nx\n:::`,
  (v: string) => "```" + v + "\ncode\n```",
  (v: string) => `# ${v}`,
  (v: string) => `Text[^${v}]\n\n[^${v}]: n`,
  (v: string) => `| a |\n|${v}|\n| b |`,
  (v: string) => `[x](https://ok.org "${v}")`,
  (v: string) => `${v}`,
  (v: string) => `<img src=x onerror=alert(1)>${v}`,
  (v: string) => `Term\n: ${v}`,
  (v: string) => `- [x] ${v}`,
  (v: string) => `:${v}:`,
  (v: string) => `==${v}==`,
  (v: string) => `![${v}](https://x.org/a.png)`,
  (v: string) => `@[x](https://vimeo.com/${v})`,
  (v: string) => `@[x](https://www.youtube.com/embed/${v})`,
  (v: string) => `@[x](/media/${v}.mp4)`,
];
it("vectors", () => {
  let n = 0;
  for (const t of TPL)
    for (const v of VEC)
      for (const auto of [false, true]) {
        const src = t(v);
        check(renderMarkdown(src, { autoloadExternal: auto }).html, src);
        n++;
      }
  console.log("checked", n);
});
it("random fuzz", () => {
  const parts = [
    "[",
    "]",
    "(",
    ")",
    "<",
    ">",
    "!",
    "@",
    '"',
    "'",
    "`",
    "```",
    ":::",
    "info",
    "details",
    "*",
    "_",
    "~",
    "^",
    "=",
    "+",
    "|",
    "-",
    "#",
    " ",
    "\n",
    "\n\n",
    "[[",
    "]]",
    "[^1]",
    "*[",
    "&#",
    "&lt;",
    "\\",
    "javascript:",
    "https://youtube.com/watch?v=dQw4w9WgXcQ",
    "https://x.org",
    "/media/aaaaaaaaaaaaaaaaaaaa.mp4",
    "onerror=",
    "<script>",
    "</",
    "data:",
    "mailto:",
    "#",
    ": ",
    "1. ",
    "> ",
    "    ",
    "{",
    "}",
    "%",
    "\u0000",
    " ",
    "ä",
  ];
  let seed = 12345;
  const rnd = (k: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % k);
  for (let i = 0; i < 10000; i++) {
    let s = "";
    const len = 3 + rnd(40);
    for (let j = 0; j < len; j++) s += parts[rnd(parts.length)];
    check(renderMarkdown(s, { autoloadExternal: rnd(2) === 1 }).html, s);
  }
}, 600000);
