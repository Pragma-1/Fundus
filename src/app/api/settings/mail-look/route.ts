import { api, json } from "@/lib/api";
import { audit } from "@/lib/audit";
import { consume } from "@/lib/rate-limit";
import { getSettings, updateSettings } from "@/lib/settings";
import { mailLookFrom, parseMailLook, storedMailLook } from "@/lib/mail-look";
import { HttpError } from "@/lib/validate";
export const dynamic = "force-dynamic";

/** The look of e-mails (administrators). */
export const GET = api("admin", async () => json(mailLookFrom((await getSettings()).mail_look)));

/**
 * Saves the look of e-mails. Body: the whole look (see parseMailLook) — every value checked, or
 * nothing is saved. The settings page sends changes as they happen (debounced).
 */
export const PUT = api("admin", async ({ body, user, ip }) => {
  if (!(await consume(`mail-look:${user!.id}`, 300, 600))) throw new HttpError(429, "Slow down a little.");
  const l = parseMailLook(await body(8 * 1024));
  if (!l) throw new HttpError(400, "Invalid e-mail look.");
  const beforeRaw = (await getSettings()).mail_look;
  const value = storedMailLook(l);
  if (value === beforeRaw) return json(l);
  const r = await updateSettings({ mail_look: value });
  if (!r.ok) throw new HttpError(400, "Invalid e-mail look.");
  // one log line when the kind of look or the closing line changes, not one per colour-picker step
  const before = mailLookFrom(beforeRaw);
  if (before.mode !== l.mode || before.note !== l.note)
    await audit(
      "admin.settings_changed",
      user!.id,
      ip,
      `mail_look mode=${l.mode}${before.note !== l.note ? ", note changed" : ""}`,
    );
  return json(l);
});
