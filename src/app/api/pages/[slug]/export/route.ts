import { api } from "@/lib/api";
import { getRevision, getVisiblePage } from "@/lib/pages";
import { levelOf } from "@/lib/access";
import { toMarkdownFile } from "@/lib/transfer";
import { download } from "@/lib/download";
import { HttpError, SLUG_RE } from "@/lib/validate";
import { getVersion, getVersionRevision, isUiLang, originalLang } from "@/lib/translation";
import { getSettings } from "@/lib/settings";
export const dynamic = "force-dynamic";

// One page — or, with ?rev=N, one of its earlier versions; with ?lang=xx its language version —
// as a Markdown file with front matter.
// Signed-in people only (the history is not public either).
export const GET = api<{ slug: string }>("user", async ({ params, req, user }) => {
  if (!SLUG_RE.test(params.slug) || params.slug.length > 80) throw new HttpError(404, "Page not found.");
  const p = await getVisiblePage(params.slug, levelOf(user));
  if (!p) throw new HttpError(404, "Page not found.");
  const r = req.nextUrl.searchParams.get("rev");
  const l = req.nextUrl.searchParams.get("lang");
  if (l !== null) {
    // a language version (its current text, or with ?rev=N an older state)
    if (!isUiLang(l)) throw new HttpError(404, "There is no version in this language.");
    const cur = await getVersion(p, l);
    // the original's own language: the page itself
    if (!cur && l === originalLang(p, await getSettings()))
      return download(toMarkdownFile(p.title, p.content), `${p.slug}.md`, "text/markdown");
    if (!cur) throw new HttpError(404, "There is no version in this language.");
    if (r === null) return download(toMarkdownFile(cur.title, cur.content), `${p.slug}.${l}.md`, "text/markdown");
    if (!/^[1-9]\d{0,8}$/.test(r)) throw new HttpError(404, "This version doesn’t exist.");
    const v = await getVersionRevision(p.id, l, Number(r));
    if (!v) throw new HttpError(404, "This version doesn’t exist.");
    return download(toMarkdownFile(v.title, v.content), `${p.slug}.${l}-v${v.rev}.md`, "text/markdown");
  }
  if (r === null) return download(toMarkdownFile(p.title, p.content), `${p.slug}.md`, "text/markdown");
  if (!/^[1-9]\d{0,8}$/.test(r)) throw new HttpError(404, "This version doesn’t exist.");
  const v = await getRevision(p.id, Number(r));
  if (!v) throw new HttpError(404, "This version doesn’t exist.");
  return download(toMarkdownFile(v.title, v.content), `${p.slug}-v${v.rev}.md`, "text/markdown");
});
