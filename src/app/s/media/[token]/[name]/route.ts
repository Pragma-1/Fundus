import { api } from "@/lib/api";
import { findMedia, serveMedia } from "@/lib/media-serve";
import { shareMayView } from "@/lib/media";
import { consume } from "@/lib/rate-limit";
import { resolveShare } from "@/lib/shares";
import { HttpError } from "@/lib/validate";
export const dynamic = "force-dynamic";

/**
 * A file shown by a shared page, for the link's visitors: only pictures of the pages inside the
 * share (and files of the wiki itself those pages show right now) — the link opens nothing else of
 * the media library.
 */
export const GET = api<{ token: string; name: string }>("public", async ({ params, req, ip }) => {
  if (ip && !(await consume(`share-view:${ip}`, 300, 300))) throw new HttpError(429, "Slow down a little.");
  const m = await findMedia(params.name);
  if (!m) throw new HttpError(404, "File not found.");
  const scope = await resolveShare(params.token);
  if (
    !scope ||
    !(await shareMayView(
      m,
      scope.pages.map((p) => p.id),
    ))
  )
    throw new HttpError(404, "File not found.");
  return serveMedia(m, req, { "X-Robots-Tag": "noindex, nofollow" });
});
