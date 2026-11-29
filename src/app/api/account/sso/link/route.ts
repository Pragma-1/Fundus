import { api, json } from "@/lib/api";
import { requirePassword } from "@/lib/auth";
import { cookieOpts } from "@/lib/session-cookie";
import { isProvider, SSO_COOKIE, startSso } from "@/lib/sso";
import { HttpError } from "@/lib/validate";
export const dynamic = "force-dynamic";

/** Starts linking a sign-in with a provider to the own account (password, or a fresh confirmation). */
export const POST = api("user", async ({ body, user, ip }) => {
  const b = await body();
  if (!isProvider(b.provider)) throw new HttpError(400, "This sign-in is not available.");
  await requirePassword(user!, b.password);
  const { url, cookie } = await startSso(b.provider, "link", { user, next: "/account", ip });
  const res = json({ url });
  res.cookies.set(SSO_COOKIE, cookie, cookieOpts(10 * 60));
  return res;
});
