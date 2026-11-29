import { api, json } from "@/lib/api";
import { unlinkIdentity } from "@/lib/sso";
import { HttpError } from "@/lib/validate";
export const dynamic = "force-dynamic";

/** Removes one of the own linked sign-ins (password, or a fresh confirmation). */
export const DELETE = api<{ id: string }>("user", async ({ body, user, ip, params }) => {
  if (!/^[1-9]\d{0,15}$/.test(params.id) || !Number.isSafeInteger(Number(params.id)))
    throw new HttpError(404, "This sign-in is no longer linked.");
  const b = await body();
  await unlinkIdentity(user!, Number(params.id), b.password, ip);
  return json({ ok: true });
});
