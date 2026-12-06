import { api, json } from "@/lib/api";
import { audit } from "@/lib/audit";
import { deleteFolderMedia, editableFolder, renameFolderMedia } from "@/lib/media";
import { consume } from "@/lib/rate-limit";
import { HttpError } from "@/lib/validate";
export const dynamic = "force-dynamic";

const fileId = (s: string) => {
  if (!/^\d{1,15}$/.test(s) || !Number.isSafeInteger(Number(s))) throw new HttpError(404, "File not found.");
  return Number(s);
};

/** Renames a picture of the page being edited. Body: { name }. Its address stays the same. */
export const PATCH = api<{ folder: string; id: string }>("editor", async ({ params, body, user, ip }) => {
  if (!(await consume(`write:${user!.id}`, 120, 600))) throw new HttpError(429, "Slow down a little.");
  const id = fileId(params.id);
  const page = await editableFolder(params.folder, user!);
  const b = await body(4096);
  const m = await renameFolderMedia(params.folder, id, b.name);
  await audit("media.renamed", user!.id, ip, `${m.name} → ${m.original_name} (${page ? page.slug : "new page"})`);
  return json({ id: m.id, title: m.original_name });
});

/** Deletes a picture of the page being edited, for good (file and entry). Uploader or administrator. */
export const DELETE = api<{ folder: string; id: string }>("editor", async ({ params, user, ip }) => {
  if (!(await consume(`media-delete:${user!.id}`, 60, 600))) throw new HttpError(429, "Slow down a little.");
  const id = fileId(params.id);
  const page = await editableFolder(params.folder, user!);
  const m = await deleteFolderMedia(params.folder, id, user!);
  await audit("media.deleted", user!.id, ip, `${m.name} (${page ? page.slug : "new page"})`);
  return json({ ok: true });
});
