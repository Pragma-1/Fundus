import { NextResponse, type NextRequest } from "next/server";
import { BASE_URL } from "@/lib/config";
import { clientIp } from "@/lib/net";
import { cookieOpts } from "@/lib/session-cookie";
import { isProvider, safePath, SSO_COOKIE, startSso } from "@/lib/sso";
import { HttpError } from "@/lib/validate";
export const dynamic = "force-dynamic";

/**
 * "Sign in with Microsoft / Google / …": sends the browser to the provider. A plain link (GET), so
 * it works without JavaScript; starting a sign-in changes nothing here except the flow cookie.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const fail = (code: string) => {
    const res = NextResponse.redirect(new URL(`/login?sso=${code}`, BASE_URL), 303);
    res.headers.set("Cache-Control", "no-store");
    return res;
  };
  if (!isProvider(provider)) return fail("unavailable");
  try {
    const { url, cookie } = await startSso(provider, "login", {
      next: safePath(req.nextUrl.searchParams.get("next")),
      ip: clientIp(req.headers),
    });
    const res = NextResponse.redirect(url, 303);
    res.cookies.set(SSO_COOKIE, cookie, cookieOpts(10 * 60));
    res.headers.set("Cache-Control", "no-store");
    return res;
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status === 429 ? "limit" : e.status === 404 ? "unavailable" : "failed");
    console.error("[sso] start:", e instanceof Error ? e.message.slice(0, 200) : "unknown");
    return fail("failed");
  }
}
