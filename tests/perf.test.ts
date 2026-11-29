import "./setup-env";
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "@/lib/markdown";
import { htmlToMarkdown } from "@/lib/html-import";
import { checkCustomCss } from "@/lib/appearance";

/*
 * Inputs that used to take minutes (work growing with the square of the length) at the largest
 * size a page may have. Rendering 512 KB of anything takes a second or a few; quadratic work at that
 * size takes far longer than the limit here, so a regression shows up as a failure, not as a slow CI.
 */
const K = 512 * 1024;
const LIMIT_MS = 12_000;
const within = (f: () => unknown) => {
  const t = Date.now();
  f();
  return Date.now() - t;
};

describe("hostile input of the largest allowed size stays linear", () => {
  const cases: [string, () => unknown][] = [
    ["task lists", () => renderMarkdown("- [ ] x\n".repeat(K / 8))],
    ["headings", () => renderMarkdown("# x\n".repeat(K / 4))],
    ["emoji between emphasis", () => renderMarkdown("*a* :smile: ".repeat(K / 12))],
    ["abbreviations between emphasis", () => renderMarkdown("*[HTML]: x\n\n" + "*a* HTML ".repeat(K / 9))],
    ["many abbreviations", () => renderMarkdown("*[a]: b\n".repeat(20000) + "a ".repeat(100000))],
    ["shortcut emoji in addresses", () => renderMarkdown("https://a.".repeat(K / 10))],
    ["unclosed wiki links", () => renderMarkdown("[[\u0000|[".repeat(K / 5) + "\n")],
    ["unclosed embeds", () => renderMarkdown("@[".repeat(K / 2))],
    ["footnote references", () => renderMarkdown("x[^1] ".repeat(K / 6) + "\n\n[^1]: n")],
    ["HTML import: long style", () => htmlToMarkdown(`<span style="${"text-decoration:".repeat(60000)};x">y</span>`)],
    ["custom CSS: unclosed functions", () => checkCustomCss("image-set(".repeat(5000))],
  ];
  for (const [name, f] of cases) it(name, () => expect(within(f)).toBeLessThan(LIMIT_MS), 60_000);
});
