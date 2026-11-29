import { api, json } from "@/lib/api";
import { cookieOpts } from "@/lib/session-cookie";
import { isProvider, safePath, SSO_COOKIE, startSso } from "@/lib/sso";
import { HttpError } from "@/lib/validate";
export const dynamic = "force-dynamic";

/**
 * Accounts without a password confirm sensitive changes by signing in with their provider again;
 * afterwards they come back to `next` (the page they were on).
 */
export const POST = api(
  "user",
  async ({ body, user, ip }) => {
    const b = await body();
    if (!isProvider(b.provider)) throw new HttpError(400, "This sign-in is not available.");
    const { url, cookie } = await startSso(b.provider, "reauth", { user, next: safePath(b.next, "/account"), ip });
    const res = json({ url });
    res.cookies.set(SSO_COOKIE, cookie, cookieOpts(10 * 60));
    return res;
  },
  { allowPending2fa: true },
);
