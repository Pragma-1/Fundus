import https from "node:https";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { forbiddenAddress } from "./net-guard";
import { HttpError } from "./validate";

/**
 * A JSON request to a sign-in provider: HTTPS only (certificate checked), the host name resolved
 * once and the connection pinned to that address (no DNS rebinding), link-local / metadata /
 * multicast addresses refused, no redirects followed, 15 s and 1 MB at most — in all, so a server
 * that answers a byte at a time can't hold a sign-in open either.
 */
export async function httpsJson(
  url: string,
  opts: { form?: Record<string, string>; auth?: string } = {},
): Promise<{ status: number; body: unknown }> {
  const unreachable = () => new HttpError(502, "The sign-in provider can’t be reached.");
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw unreachable();
  }
  if (u.protocol !== "https:" || u.username || u.password) throw unreachable();
  const hostname = u.hostname.replace(/^\[|\]$/g, "");
  let address: string;
  try {
    address = isIP(hostname) ? hostname : (await lookup(hostname)).address;
  } catch {
    throw unreachable();
  }
  if (forbiddenAddress(address)) throw new HttpError(400, "This address of the sign-in provider is not allowed.");
  const body = opts.form ? new URLSearchParams(opts.form).toString() : undefined;
  const headers: Record<string, string> = {
    host: u.host,
    accept: "application/json",
    "user-agent": "Fundus",
  };
  if (body) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    headers["content-length"] = String(Buffer.byteLength(body));
  }
  if (opts.auth) headers.authorization = opts.auth;
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: address,
        port: Number(u.port || 443),
        method: body ? "POST" : "GET",
        path: u.pathname + u.search,
        headers,
        servername: isIP(hostname) ? undefined : hostname,
        timeout: 10_000,
        minVersion: "TLSv1.2",
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > 1024 * 1024) {
            req.destroy(new Error("response too large"));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => {
          let parsed: unknown = null;
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            /* not JSON: the caller sees null */
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
        res.on("error", () => reject(unreachable()));
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    const deadline = setTimeout(() => req.destroy(new Error("took too long")), 15_000);
    req.on("close", () => clearTimeout(deadline));
    req.on("error", (e) => {
      console.error("[sso] connection:", e.message.slice(0, 200));
      reject(unreachable());
    });
    if (body) req.write(body);
    req.end();
  });
}
