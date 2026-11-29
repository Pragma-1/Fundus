import { NextResponse, type NextRequest } from "next/server";
import { BASE_URL } from "@/lib/config";
import { clientIp } from "@/lib/net";
import { resolveSession } from "@/lib/auth";
import { cookieOpts, MFA_COOKIE, SESSION_COOKIE } from "@/lib/session-cookie";
import { finishSso, isProvider, SSO_COOKIE } from "@/lib/sso";
import { langFromRequest } from "@/lib/i18n-server";
export const dynamic = "force-dynamic";

/** Where the provider sends the browser back: sign in, link or confirm — then on to the page. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const go = (path: string) => {
    const res = NextResponse.redirect(new URL(path, BASE_URL), 303);
    res.headers.set("Cache-Control", "no-store");
    // the flow is over, whatever happened: its cookie goes
    res.cookies.set(SSO_COOKIE, "", cookieOpts(0));
    return res;
  };
  if (!isProvider(provider)) return go("/login?sso=unavailable");
  let lang: "de" | "en" = "en";
  try {
    lang = await langFromRequest(req);
  } catch {
    /* default */
  }
  const user = await resolveSession(req.cookies.get(SESSION_COOKIE)?.value);
  const r = await finishSso(provider, req.nextUrl.searchParams, req.cookies.get(SSO_COOKIE)?.value, user, {
    ip: clientIp(req.headers),
    ua: req.headers.get("user-agent"),
    lang,
  });
  if (r.kind === "error") return go(`${r.to}?sso=${r.code}`);
  if (r.kind === "done") return go(r.to);
  if (r.mfa) {
    const res = go(`/login?mfa=1&next=${encodeURIComponent(r.next)}`);
    res.cookies.set(MFA_COOKIE, r.token, cookieOpts(r.ttl));
    return res;
  }
  const res = go(r.next);
  res.cookies.set(SESSION_COOKIE, r.token, cookieOpts(r.ttl));
  res.cookies.set(MFA_COOKIE, "", cookieOpts(0));
  return res;
}
