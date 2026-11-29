import { api } from "@/lib/api";
import { audit } from "@/lib/audit";
import { stamp } from "@/lib/download";
import { consume } from "@/lib/rate-limit";
import { exportWikiZip } from "@/lib/transfer";
import { HttpError } from "@/lib/validate";
import { levelOf } from "@/lib/access";
import { getSettings } from "@/lib/settings";
export const dynamic = "force-dynamic";

// Whole wiki as one ZIP, streamed: pages as Markdown folders + media, or (?format=html) as HTML
// files that can be read offline in any browser, with a table of contents.
export const GET = api("admin", async ({ req, user, ip, lang }) => {
  const format = req.nextUrl.searchParams.get("format") === "html" ? "html" : "md";
  if (!(await consume(`export:${user!.id}`, 10, 3600))) throw new HttpError(429, "Slow down a little.");
  await audit("admin.export", user!.id, ip, format === "html" ? "whole wiki (zip, html)" : "whole wiki (zip)");
  const stream = exportWikiZip(levelOf(user), format, { lang, siteName: (await getSettings()).site_name });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="fundus-${format === "html" ? "html-" : ""}${stamp()}.zip"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
