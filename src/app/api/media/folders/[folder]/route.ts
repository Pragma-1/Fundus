import { api, json } from "@/lib/api";
import { audit } from "@/lib/audit";
import { editableFolder, folderMedia, folderUsage, storeUpload, type MediaRow } from "@/lib/media";
import { consume } from "@/lib/rate-limit";
import { getSettings } from "@/lib/settings";
import { HttpError } from "@/lib/validate";
export const dynamic = "force-dynamic";

/**
 * The pictures and videos of one page (its folder), for the person editing it. Every language
 * version of the page shares them; no other page's files are reachable here.
 */
export const GET = api<{ folder: string }>("editor", async ({ params, user }) => {
  const page = await editableFolder(params.folder, user!);
  const files = await folderMedia(params.folder);
  const usage = page ? await folderUsage(page.id) : new Map<string, string[]>();
  const original = page?.lang ?? (await getSettings()).language;
  return json({
    files: files.map((m) => ({
      ...publicFile(m),
      can_delete: user!.role === "admin" || m.created_by === user!.id,
      // the saved texts that show it: the page's own language and its versions
      used_in: [...new Set((usage.get(m.name) ?? []).map((l) => l || original))].sort(),
    })),
  });
});

// Raw request body = the file. Type is decided by the file's own bytes, never by headers or the name.
export const POST = api<{ folder: string }>("editor", async ({ params, req, user, ip }) => {
  const page = await editableFolder(params.folder, user!);
  if (!(await consume(`upload:${user!.id}`, 60, 3600))) throw new HttpError(429, "Too many uploads. Try again later.");
  if (!req.body) throw new HttpError(400, "Empty request.");
  const declared = Number(req.headers.get("content-length") || 0);
  const m = await storeUpload(req.body, declared, req.nextUrl.searchParams.get("name"), user!.id, params.folder);
  await audit(
    "media.uploaded",
    user!.id,
    ip,
    `${m.name} (${m.mime}, ${Math.round(m.size / 1024)} KB) → ${page ? page.slug : "new page"}`,
  );
  return json({ ...publicFile(m), can_delete: true, used_in: [], url: `/media/${m.name}` }, 201);
});

const publicFile = (m: MediaRow) => ({
  id: m.id,
  name: m.name,
  title: m.original_name,
  kind: m.kind,
  mime: m.mime,
  size: m.size,
  created_at: m.created_at,
});
