import { api, json } from "@/lib/api";
import { HttpError } from "@/lib/validate";
import { consume } from "@/lib/rate-limit";
import { audit } from "@/lib/audit";
import { deeplDraft, versionTarget } from "@/lib/translation";
import { DeeplError } from "@/lib/deepl";
export const dynamic = "force-dynamic";

/** Characters one person may send to DeepL per hour (the owner pays for them). */
const CHARS_PER_HOUR = 200_000;

/**
 * A draft of the page's version in this language, by DeepL. Nothing is saved: the editor puts the
 * draft into the editor, and the person checks it and saves it, or not. Only pages up to the level
 * the owner allows; per person and hour at most 30 drafts and 200,000 characters (each one costs),
 * and every draft is in the security log with its size.
 */
export const POST = api<{ slug: string; lang: string }>("editor", async ({ user, params, ip }) => {
  const { page, lang } = await versionTarget(params, user);
  const chars = page.title.length + page.content.length; // at most this much is sent
  if (
    !(await consume(`deepl:${user!.id}`, 30, 3600)) ||
    !(await consume(`deepl-chars:${user!.id}`, CHARS_PER_HOUR, 3600, chars))
  )
    throw new HttpError(429, "That's enough drafts for now. Try again in an hour.");
  try {
    const draft = await deeplDraft(page, lang);
    await audit("page.deepl_draft", user!.id, ip, `${page.slug} (${lang}), ${chars} characters`);
    return json(draft);
  } catch (e) {
    if (e instanceof DeeplError) throw new HttpError(e.kind === "request" ? 400 : 503, e.message);
    throw e;
  }
});
