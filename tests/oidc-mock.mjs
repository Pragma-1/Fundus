// A small OpenID Connect provider for tests: discovery, keys, authorization (no login page — the
// person who "signs in" is set by the test), token endpoint with PKCE, client secret and single-use
// codes. HTTPS with a self-signed certificate for 127.0.0.1 (made with openssl).
import https from "node:https";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

/** A self-signed certificate for 127.0.0.1: { key, cert, certFile }. */
function selfSigned() {
  const dir = mkdtempSync(path.join(tmpdir(), "fd-oidc-"));
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "2",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  return { key: readFileSync(key), cert: readFileSync(cert), certFile: cert };
}

export async function startOidcMock({ clientId = "wiki-client", clientSecret = "wiki-secret", tls } = {}) {
  const t = tls ?? selfSigned();
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const other = await generateKeyPair("RS256"); // a key the provider doesn't publish
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const codes = new Map();
  const mock = {
    base: "",
    clientId,
    clientSecret,
    certFile: t.certFile,
    cert: t.cert,
    /** who signs in next (claims added to the ID token) */
    user: { sub: "user-1", email: "anna@example.org", email_verified: true, name: "Anna" },
    /** changes the ID token's claims before signing (for broken tokens) */
    tamper: null,
    /** "other": sign with an unpublished key; "none": unsigned; "hs256": HMAC with the client secret */
    sign: "ok",
    /** what the last authorization request asked for */
    lastAuth: null,
    tokenRequests: 0,
    close: () => new Promise((r) => server.close(r)),
  };

  const json = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const issueToken = async (c) => {
    const now = Math.floor(Date.now() / 1000);
    let claims = { iss: mock.base, aud: clientId, iat: now, exp: now + 300, nonce: c.nonce, ...c.user };
    if (mock.tamper) claims = mock.tamper(claims);
    if (mock.sign === "none") {
      const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
      return `${enc({ alg: "none", typ: "JWT" })}.${enc(claims)}.`;
    }
    if (mock.sign === "hs256")
      return new SignJWT(claims).setProtectedHeader({ alg: "HS256", kid: "k1" }).sign(Buffer.from(clientSecret));
    return new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .sign(mock.sign === "other" ? other.privateKey : privateKey);
  };

  const server = https.createServer({ key: t.key, cert: t.cert }, (req, res) => {
    const u = new URL(req.url, mock.base);
    if (req.method === "GET" && u.pathname === "/.well-known/openid-configuration")
      return json(res, 200, {
        issuer: mock.base,
        authorization_endpoint: `${mock.base}/authorize`,
        token_endpoint: `${mock.base}/token`,
        jwks_uri: `${mock.base}/jwks`,
        token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
      });
    if (req.method === "GET" && u.pathname === "/jwks") return json(res, 200, { keys: [jwk] });
    if (req.method === "GET" && u.pathname === "/authorize") {
      const q = Object.fromEntries(u.searchParams);
      mock.lastAuth = q;
      if (q.client_id !== clientId || q.response_type !== "code" || q.code_challenge_method !== "S256")
        return json(res, 400, { error: "invalid_request" });
      const code = randomBytes(16).toString("hex");
      codes.set(code, { ...q, user: { ...mock.user } });
      const back = new URL(q.redirect_uri);
      back.searchParams.set("code", code);
      back.searchParams.set("state", q.state);
      res.writeHead(302, { location: back.href });
      return res.end();
    }
    if (req.method === "POST" && u.pathname === "/token") {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", async () => {
        mock.tokenRequests++;
        const f = Object.fromEntries(new URLSearchParams(body));
        let id = f.client_id,
          secret = f.client_secret;
        const auth = req.headers.authorization;
        if (auth?.startsWith("Basic ")) {
          const [a, b] = Buffer.from(auth.slice(6), "base64").toString().split(":");
          id = decodeURIComponent(a);
          secret = decodeURIComponent(b);
        }
        const c = codes.get(f.code);
        codes.delete(f.code); // single use
        if (!c || id !== clientId || secret !== clientSecret) return json(res, 400, { error: "invalid_grant" });
        if (f.redirect_uri !== c.redirect_uri) return json(res, 400, { error: "invalid_grant" });
        const challenge = createHash("sha256")
          .update(f.code_verifier ?? "")
          .digest("base64url");
        if (challenge !== c.code_challenge) return json(res, 400, { error: "invalid_grant" });
        json(res, 200, { access_token: "x", token_type: "Bearer", id_token: await issueToken(c) });
      });
      return;
    }
    json(res, 404, { error: "not_found" });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  mock.base = `https://127.0.0.1:${server.address().port}`;
  /** What a browser does at the provider: follows the authorization URL, returns where it sends it back. */
  mock.authorize = (url) =>
    new Promise((resolve, reject) => {
      https
        .get(url, { ca: [t.cert] }, (res) => {
          res.resume();
          resolve(res.headers.location ?? null);
        })
        .on("error", reject);
    });
  return mock;
}
