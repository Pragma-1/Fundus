import { api } from "@/lib/api";
import { findMedia, serveMedia } from "@/lib/media-serve";
import { mayViewMedia } from "@/lib/media";
import { levelOf } from "@/lib/access";
import { HttpError } from "@/lib/validate";
export const dynamic = "force-dynamic";

// Uploaded files. Same read permission as the wiki itself; a page's pictures are as private as the
// page (not found for everyone who can't see it), a new page's only for its uploader.
export const GET = api<{ name: string }>(
  "public",
  async ({ params, req, user }) => {
    const m = await findMedia(params.name);
    if (!m || !(await mayViewMedia(m, levelOf(user), user?.id ?? null))) throw new HttpError(404, "File not found.");
    return serveMedia(m, req);
  },
  { readGate: true },
);
