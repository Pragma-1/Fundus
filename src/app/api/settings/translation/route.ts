import { api, json } from "@/lib/api";
import { audit } from "@/lib/audit";
import { assertOwnerPassword } from "@/lib/backup-auth";
import { updateSettings } from "@/lib/settings";
import { DeeplError, deeplKey, deeplUsage, keyKind, setDeeplKey, validKey } from "@/lib/deepl";
import { deeplStatus } from "@/lib/translation";
import { HttpError } from "@/lib/validate";
export const dynamic = "force-dynamic";

/** DeepL for drafts of language versions: what's set up and how much is used (never the key). */
export const GET = api("admin", async () => json(await deeplStatus(true)));

/**
 * What may go to DeepL is the owner's decision, with the password: page texts leave the server.
 * A new key is tried before it is stored. Body: { key?: string | null, max_access?: 0 | 1 | 2, password }.
 */
export const PUT = api("admin", async ({ body, user, ip }) => {
  const b = { ...(await body()) };
  await assertOwnerPassword(user, b.password);
  delete b.password;
  for (const k of Object.keys(b))
    if (!["max_access", "key"].includes(k)) throw new HttpError(400, `Unknown setting: ${k}`);
  const detail: string[] = [];
  let maxAccess: number | undefined;
  if (b.max_access !== undefined) {
    if (b.max_access !== 0 && b.max_access !== 1 && b.max_access !== 2)
      throw new HttpError(400, "Invalid value for max_access.");
    maxAccess = b.max_access;
    detail.push(`translation_max_access=${b.max_access}`);
  }
  let key: string | null | undefined;
  if (b.key !== undefined) {
    if (b.key !== null && (typeof b.key !== "string" || !validKey(b.key.trim())))
      throw new HttpError(400, "Enter the API key as DeepL shows it in your account.", "key");
    key = b.key === null ? null : (b.key as string).trim();
    if (key) {
      try {
        await deeplUsage(key);
      } catch (e) {
        throw new HttpError(400, e instanceof DeeplError ? e.message : "DeepL can’t be reached.", "key");
      }
    }
    detail.push(key ? `deepl_key=(set, ${keyKind(key)})` : "deepl_key=(removed)");
  }
  if (!detail.length) throw new HttpError(400, "No settings supplied.");
  // a free key: DeepL may use the texts to improve its services and offers no data processing
  // agreement, so only pages everyone who can read the wiki sees may go there
  const stored = key === undefined ? await deeplKey() : key;
  const kind = stored ? keyKind(stored) : null;
  if (kind === "free" && maxAccess !== undefined && maxAccess > 0)
    throw new HttpError(
      400,
      "With a free DeepL key, only pages everyone who can read the wiki sees can be sent.",
      "max_access",
    );
  if (maxAccess !== undefined || kind === "free") {
    const r = await updateSettings({ translation_max_access: kind === "free" ? 0 : maxAccess! });
    if (!r.ok) throw new HttpError(400, r.error);
  }
  if (key !== undefined) await setDeeplKey(key);
  await audit("admin.settings_changed", user!.id, ip, detail.join(", "));
  return json(await deeplStatus(true));
});
