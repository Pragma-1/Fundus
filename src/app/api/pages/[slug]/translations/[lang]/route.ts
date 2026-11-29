import { api, json } from "@/lib/api";
import { editComment, HttpError, int, str } from "@/lib/validate";
import { consume } from "@/lib/rate-limit";
import { audit } from "@/lib/audit";
import { LIMITS } from "@/lib/config";
import { deleteVersion, getVersion, saveVersion, versionTarget } from "@/lib/translation";
export const dynamic = "force-dynamic";

type P = { slug: string; lang: string };

/** Saves a language version (creates it with expectedRev 0). Body: { title, content, expectedRev, comment? }. */
export const PUT = api<P>("editor", async ({ body, user, params, ip }) => {
  if (!(await consume(`write:${user!.id}`, 120, 600))) throw new HttpError(429, "Slow down a little.");
  const { page, lang } = await versionTarget(params, user);
  const b = await body(LIMITS.pageBytes + 8192);
  const title = str(b.title, "Title", { max: LIMITS.titleChars });
  const content = str(b.content, "Content", { max: LIMITS.pageBytes, optional: true, trim: false });
  if (Buffer.byteLength(content) > LIMITS.pageBytes) throw new HttpError(413, "This page is too large.");
  const expectedRev = int(b.expectedRev, "Revision");
  if (expectedRev < 0) throw new HttpError(400, "Revision must be a whole number.", "Revision");
  const r = await saveVersion({
    pageId: page.id,
    lang,
    title,
    content,
    expectedRev,
    userId: user!.id,
    comment: editComment(b.comment),
  });
  if (expectedRev === 0) await audit("page.version_created", user!.id, ip, `${page.slug} (${lang})`);
  return json({ slug: r.slug, rev: r.rev });
});

/** Deletes a language version with its history (its author or an administrator). */
export const DELETE = api<P>("editor", async ({ user, params, ip }) => {
  if (!(await consume(`write:${user!.id}`, 120, 600))) throw new HttpError(429, "Slow down a little.");
  const { page, lang } = await versionTarget(params, user);
  const v = await getVersion(page, lang);
  if (!v) throw new HttpError(404, "There is no version in this language.");
  if (user!.role !== "admin" && v.createdBy !== user!.id)
    throw new HttpError(403, "Only its author or an administrator can delete this version.");
  await deleteVersion(page.id, lang, page.slug);
  await audit("page.version_deleted", user!.id, ip, `${page.slug} (${lang})`);
  return json({ ok: true });
});
