import { api } from "@/lib/api";
import { BASE_URL } from "@/lib/config";
import { effectiveAccess, levelOf } from "@/lib/access";
import { getVisiblePage } from "@/lib/pages";
import { htmlResponse } from "@/lib/html-export";
import { mayViewMedia, mediaFilesFor } from "@/lib/media";
import { consume } from "@/lib/rate-limit";
import { getSettings } from "@/lib/settings";
import { shownPage } from "@/lib/system-pages";
import { isUiLang } from "@/lib/translation";
import { HttpError, SLUG_RE } from "@/lib/validate";
export const dynamic = "force-dynamic";

/** A page as one HTML file (pictures inside), for everyone who may read it — like the PDF. */
export const GET = api<{ slug: string }>(
  "public",
  async ({ params, user, ip, lang, req }) => {
    if (!SLUG_RE.test(params.slug) || params.slug.length > 80) throw new HttpError(404, "Page not found.");
    const who = user ? `u${user.id}` : ip ? `ip:${ip}` : null;
    if (who && !(await consume(`html:${who}`, 30, 600))) throw new HttpError(429, "Slow down a little.");
    const stored = await getVisiblePage(params.slug, levelOf(user));
    if (!stored) throw new HttpError(404, "Page not found.");
    // as the reader sees it (their language's version too), or the language asked for with ?lang=
    const show = req.nextUrl.searchParams.get("lang");
    const page = (await shownPage(stored, lang, { show: isUiLang(show) ? show : undefined })).page;
    return htmlResponse(page, {
      lang,
      siteName: (await getSettings()).site_name,
      pageUrl: `${BASE_URL}/w/${page.slug}`,
      access: await effectiveAccess(stored.id),
      files: await mediaFilesFor([page.content], (m) => mayViewMedia(m, levelOf(user), user?.id ?? null)),
    });
  },
  { readGate: true },
);
