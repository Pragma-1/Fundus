import { createHash } from "node:crypto";
import { createLocalJWKSet, errors as joseErrors, jwtVerify, type JSONWebKeySet, type JWTPayload } from "jose";
import { BASE_URL, SECURE_COOKIES, trimSlashes } from "./config";
import { all, now, one, pgCode, run, sql, tx } from "./db";
import { decrypt, encrypt, randomToken, safeEqual } from "./crypto";
import { audit } from "./audit";
import { getSettings, type Settings } from "./settings";
import { consume } from "./rate-limit";
import { httpsJson } from "./sso-http";
import { createSession, MFA_TTL, requirePassword, userById, type SessionUser } from "./auth";
import { EMAIL_RE, HttpError, USERNAME_RE } from "./validate";
import { composeMail, isMailConfigured, sendMail } from "./mail";
import { translate, type Lang } from "./i18n";
import { msg } from "./msg";

/*
 * Sign-in with Microsoft (Entra ID / Microsoft accounts), Google, or another OpenID Connect
 * provider (Authentik, Keycloak, …): the authorization code flow with PKCE, state and nonce.
 *
 *  - The wiki is a confidential client: the code is exchanged server to server, with the client
 *    secret, over HTTPS to the provider's own token endpoint. The ID token's signature is checked
 *    against the provider's published keys (asymmetric algorithms only), and so are issuer,
 *    audience, expiry and the nonce of this very sign-in.
 *  - A person is recognised by the provider's stable id (Google "sub", Microsoft tenant + object
 *    id, "issuer|sub" elsewhere) — never by an e-mail address, which a provider may not have
 *    checked. An e-mail address is only used to find or create an account when the owner allows
 *    it, and only an address the provider vouches for; administrators are never linked that way.
 *  - The flow's secrets (state, nonce, PKCE verifier, who started it) live in an encrypted,
 *    HttpOnly cookie for 10 minutes, bound to the browser — and, for linking a sign-in or
 *    confirming one's identity, to the session that started it.
 *  - Two-factor authentication still applies after a sign-in with a provider.
 */

export const PROVIDERS = ["microsoft", "google", "oidc"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const isProvider = (v: unknown): v is Provider =>
  typeof v === "string" && (PROVIDERS as readonly string[]).includes(v);
export type Mode = "login" | "link" | "reauth";

const P = SECURE_COOKIES ? "__Host-" : "";
export const SSO_COOKIE = `${P}wiki_sso`;
const FLOW_TTL = 10 * 60;
/** How long a fresh sign-in counts as "just confirmed" for accounts without a password. */
const REAUTH_TTL = 5 * 60;
const MAX_IDENTITIES = 10;

const redirectUri = (p: Provider) => `${BASE_URL}/api/auth/sso/${p}/callback`;

/* ------------------------------------------------------------------ settings */

export const MS_TENANT_RE =
  /^(?:common|organizations|consumers|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?=.{4,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)$/i;
export const CLIENT_ID_RE = /^[\w.@:+/-]{1,200}$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Client secrets: write-only, encrypted, outside the regular settings (never sent to a browser). */
const secretKey = (p: Provider) => `sso_${p}_secret_enc`;
export async function setSsoSecret(p: Provider, plain: string | null) {
  if (plain === null) await run(sql`DELETE FROM settings WHERE key = ${secretKey(p)}`);
  else
    await run(
      sql`INSERT INTO settings(key, value) VALUES (${secretKey(p)}, ${JSON.stringify(encrypt(plain, `sso:${p}:secret`))})
          ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    );
}
async function ssoSecret(p: Provider): Promise<string | null> {
  const r = await one<{ value: string }>(sql`SELECT value FROM settings WHERE key = ${secretKey(p)}`);
  if (!r) return null;
  try {
    return decrypt(JSON.parse(r.value) as string, `sso:${p}:secret`);
  } catch {
    return null;
  }
}
export const hasSsoSecret = async (p: Provider) => (await ssoSecret(p)) !== null;

export function providerName(p: Provider, cfg: Pick<Settings, "sso_oidc_name">): string {
  return p === "microsoft" ? "Microsoft" : p === "google" ? "Google" : cfg.sso_oidc_name || "OpenID Connect";
}

type Resolved = {
  id: Provider;
  name: string;
  clientId: string;
  secret: string;
  discovery: string;
  algorithms: string[];
  /** the configured issuer (other providers): the discovery document must name exactly this one */
  issuer?: string;
};

/** The provider if it is switched on and complete, else null. */
async function resolve(p: Provider, cfg: Settings): Promise<Resolved | null> {
  const name = providerName(p, cfg);
  const RSA = ["RS256"];
  if (p === "microsoft") {
    if (!cfg.sso_microsoft_enabled || !CLIENT_ID_RE.test(cfg.sso_microsoft_client_id)) return null;
    if (!MS_TENANT_RE.test(cfg.sso_microsoft_tenant)) return null;
    const secret = await ssoSecret(p);
    if (!secret) return null;
    return {
      id: p,
      name,
      clientId: cfg.sso_microsoft_client_id,
      secret,
      discovery: `https://login.microsoftonline.com/${encodeURIComponent(cfg.sso_microsoft_tenant.toLowerCase())}/v2.0/.well-known/openid-configuration`,
      algorithms: RSA,
    };
  }
  if (p === "google") {
    if (!cfg.sso_google_enabled || !CLIENT_ID_RE.test(cfg.sso_google_client_id)) return null;
    const secret = await ssoSecret(p);
    if (!secret) return null;
    return {
      id: p,
      name,
      clientId: cfg.sso_google_client_id,
      secret,
      discovery: "https://accounts.google.com/.well-known/openid-configuration",
      algorithms: RSA,
    };
  }
  if (!cfg.sso_oidc_enabled || !CLIENT_ID_RE.test(cfg.sso_oidc_client_id) || !cfg.sso_oidc_issuer) return null;
  const secret = await ssoSecret(p);
  if (!secret) return null;
  const issuer = trimSlashes(cfg.sso_oidc_issuer);
  return {
    id: p,
    name,
    clientId: cfg.sso_oidc_client_id,
    secret,
    discovery: `${issuer}/.well-known/openid-configuration`,
    issuer,
    algorithms: ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"],
  };
}

/** Providers that are on and complete, for the sign-in page and the account page. */
export async function enabledProviders(cfg?: Settings): Promise<{ id: Provider; name: string }[]> {
  const c = cfg ?? (await getSettings());
  const out: { id: Provider; name: string }[] = [];
  for (const p of PROVIDERS) if (await resolve(p, c)) out.push({ id: p, name: providerName(p, c) });
  return out;
}

/* ----------------------------------------------------------------- discovery */

type Disco = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  token_endpoint_auth_methods_supported?: string[];
};
type Cached = { doc: Disco; jwks: JSONWebKeySet; at: number; jwksAt: number };
const g = globalThis as unknown as { __wikiSsoDisco?: Map<string, Cached> };
const discoCache = () => (g.__wikiSsoDisco ??= new Map());

const httpsUrlOk = (v: unknown): v is string => {
  if (typeof v !== "string" || v.length > 500) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password;
  } catch {
    return false;
  }
};

async function fetchJwks(uri: string): Promise<JSONWebKeySet> {
  const r = await httpsJson(uri);
  const keys = (r.body as { keys?: unknown })?.keys;
  if (r.status !== 200 || !Array.isArray(keys) || keys.length > 100 || keys.some((k) => !k || typeof k !== "object"))
    throw new HttpError(502, "The sign-in provider’s keys can’t be read.");
  return { keys: keys as JSONWebKeySet["keys"] };
}

/** The provider's discovery document and keys (cached for an hour). */
async function discover(r: Pick<Resolved, "discovery" | "issuer">, fresh = false): Promise<Cached> {
  const c = discoCache().get(r.discovery);
  if (c && !fresh && Date.now() - c.at < 3600_000) return c;
  const res = await httpsJson(r.discovery);
  const d = res.body as Partial<Disco> | null;
  if (
    res.status !== 200 ||
    !d ||
    typeof d.issuer !== "string" ||
    d.issuer.length > 300 ||
    !httpsUrlOk(d.authorization_endpoint) ||
    !httpsUrlOk(d.token_endpoint) ||
    !httpsUrlOk(d.jwks_uri)
  )
    throw new HttpError(502, "The sign-in provider’s configuration can’t be read.");
  // another provider must be exactly the one configured (OpenID Connect Discovery, section 4.3)
  if (r.issuer !== undefined && trimSlashes(d.issuer) !== r.issuer)
    throw new HttpError(502, "The sign-in provider names a different issuer than configured.");
  const doc: Disco = {
    issuer: d.issuer,
    authorization_endpoint: d.authorization_endpoint!,
    token_endpoint: d.token_endpoint!,
    jwks_uri: d.jwks_uri!,
    token_endpoint_auth_methods_supported: Array.isArray(d.token_endpoint_auth_methods_supported)
      ? d.token_endpoint_auth_methods_supported.filter((x): x is string => typeof x === "string").slice(0, 20)
      : undefined,
  };
  const out: Cached = { doc, jwks: await fetchJwks(doc.jwks_uri), at: Date.now(), jwksAt: Date.now() };
  discoCache().set(r.discovery, out);
  return out;
}

/** Checks another provider's address before it is saved: its discovery document must be readable and name it. */
export async function checkIssuer(issuer: string) {
  const i = trimSlashes(issuer);
  await discover({ discovery: `${i}/.well-known/openid-configuration`, issuer: i }, true);
}

/* --------------------------------------------------------------- flow cookie */

type Flow = {
  p: Provider;
  s: string; // state
  n: string; // nonce
  v: string; // PKCE verifier
  m: Mode;
  u?: number; // the account linking or confirming
  h?: string; // …and its session
  r: string; // where to go afterwards
  e: number; // expires
};

/** A local path to return to (no other site, no scheme tricks). */
export const safePath = (v: unknown, fallback = "/"): string =>
  typeof v === "string" && v.length <= 200 && /^\/(?![/\\])[\w\-/.]*(?:\?[\w=&%.-]*)?$/.test(v) ? v : fallback;

const b64url = (b: Buffer) => b.toString("base64url");

/** Starts a sign-in: the provider's address to send the browser to, and the cookie that remembers it. */
export async function startSso(
  p: Provider,
  mode: Mode,
  ctx: { user?: SessionUser | null; next?: string; ip: string | null },
): Promise<{ url: string; cookie: string }> {
  const cfg = await getSettings();
  const r = await resolve(p, cfg);
  if (!r) throw new HttpError(404, "This sign-in is not available.");
  if (ctx.ip && !(await consume(`sso-start:${ctx.ip}`, 60, 900)))
    throw new HttpError(429, "Too many sign-ins. Try again later.");
  if (mode !== "login" && !ctx.user) throw new HttpError(401, "Please sign in.");
  if (mode === "reauth") {
    const mine = await one(sql`SELECT 1 FROM user_identities WHERE user_id = ${ctx.user!.id} AND provider = ${p}`);
    if (!mine) throw new HttpError(400, "No sign-in with this provider is linked to your account.");
  }
  const { doc } = await discover(r);
  const flow: Flow = {
    p,
    s: randomToken(24),
    n: randomToken(24),
    v: randomToken(48),
    m: mode,
    r: safePath(ctx.next, mode === "login" ? "/" : "/account"),
    e: now() + FLOW_TTL,
  };
  if (ctx.user) {
    flow.u = ctx.user.id;
    flow.h = ctx.user.sessionHash;
  }
  const u = new URL(doc.authorization_endpoint);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", r.clientId);
  u.searchParams.set("redirect_uri", redirectUri(p));
  u.searchParams.set("scope", "openid profile email");
  u.searchParams.set("state", flow.s);
  u.searchParams.set("nonce", flow.n);
  u.searchParams.set("code_challenge", b64url(createHash("sha256").update(flow.v).digest()));
  u.searchParams.set("code_challenge_method", "S256");
  // confirming one's identity asks for the credentials again where the provider supports it
  u.searchParams.set("prompt", mode === "reauth" && p !== "google" ? "login" : "select_account");
  return { url: u.href, cookie: encrypt(JSON.stringify(flow), "sso-flow") };
}

function readFlow(cookie: string | undefined): Flow | null {
  if (!cookie || cookie.length > 4000) return null;
  try {
    const f = JSON.parse(decrypt(cookie, "sso-flow")) as Flow;
    if (!isProvider(f.p) || typeof f.s !== "string" || typeof f.n !== "string" || typeof f.v !== "string") return null;
    if (!["login", "link", "reauth"].includes(f.m) || typeof f.e !== "number" || f.e < now()) return null;
    return f;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------- tokens */

type Claims = JWTPayload & Record<string, unknown>;

async function exchange(r: Resolved, doc: Disco, code: string, verifier: string): Promise<string> {
  const form: Record<string, string> = {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri(r.id),
    code_verifier: verifier,
  };
  const methods = doc.token_endpoint_auth_methods_supported;
  let auth: string | undefined;
  if (methods && !methods.includes("client_secret_post") && methods.includes("client_secret_basic"))
    auth = `Basic ${Buffer.from(`${encodeURIComponent(r.clientId)}:${encodeURIComponent(r.secret)}`).toString("base64")}`;
  else Object.assign(form, { client_id: r.clientId, client_secret: r.secret });
  const res = await httpsJson(doc.token_endpoint, { form, auth });
  const b = res.body as { id_token?: unknown; error?: unknown } | null;
  if (res.status !== 200 || typeof b?.id_token !== "string" || b.id_token.length > 20_000) {
    const code = typeof b?.error === "string" ? b.error.replace(/[^\w.-]/g, "").slice(0, 60) : `HTTP ${res.status}`;
    console.error(`[sso] ${r.id}: the token endpoint refused the code (${code})`);
    throw new SsoError("failed");
  }
  return b.id_token;
}

class SsoError extends Error {
  constructor(readonly code: SsoErrorCode) {
    super(code);
  }
}
export type SsoErrorCode =
  | "expired"
  | "cancelled"
  | "failed"
  | "unavailable"
  | "no-account"
  | "exists"
  | "disabled"
  | "taken"
  | "domain"
  | "admin"
  | "limit"
  | "mismatch"
  | "session"
  | "too-many";

/** What the sign-in page and the account page say for each outcome. */
export const SSO_MESSAGES: Record<SsoErrorCode | "linked" | "confirmed", string> = {
  expired: msg("The sign-in took too long or was started in another tab. Try again."),
  cancelled: msg("The sign-in was cancelled."),
  failed: msg("The sign-in couldn’t be completed. Try again, or ask an administrator."),
  unavailable: msg("This sign-in is not available."),
  "no-account": msg(
    "No account here is linked to this sign-in. Sign in with your password once and link it on your account page.",
  ),
  exists: msg(
    "An account with this e-mail address exists already. Sign in with your password once and link the sign-in on your account page.",
  ),
  disabled: msg("This account is disabled."),
  taken: msg("This sign-in is already linked to another account."),
  domain: msg("Accounts with this e-mail address can’t sign in here."),
  admin: msg(
    "Administrator accounts are never linked automatically. Sign in with your password and link the sign-in on your account page.",
  ),
  limit: msg("Too many sign-ins. Try again later."),
  mismatch: msg("You signed in with a different account than the one linked here."),
  session: msg("Your session changed in the meantime. Try again."),
  "too-many": msg("You can link at most 10 sign-ins."),
  linked: msg("The sign-in was linked. From now on you can use it to sign in."),
  confirmed: msg("Confirmed. For the next 5 minutes you can make changes that need your confirmation."),
};

async function verifyIdToken(r: Resolved, c: Cached, idToken: string, nonce: string): Promise<Claims> {
  const opts = { audience: r.clientId, algorithms: r.algorithms, clockTolerance: 120 };
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(idToken, createLocalJWKSet(c.jwks), opts));
  } catch (e) {
    // keys rotate: fetch them again once a minute at most, then try once more
    if (!(e instanceof joseErrors.JWKSNoMatchingKey) || Date.now() - c.jwksAt < 60_000) throw e;
    c.jwks = await fetchJwks(c.doc.jwks_uri);
    c.jwksAt = Date.now();
    ({ payload } = await jwtVerify(idToken, createLocalJWKSet(c.jwks), opts));
  }
  const claims = payload as Claims;
  if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 255) throw new Error("no subject");
  if (typeof claims.exp !== "number" || typeof claims.iat !== "number") throw new Error("no exp/iat");
  if (claims.iat > now() + 120 || claims.iat < now() - FLOW_TTL - 120) throw new Error("iat out of range");
  if (typeof claims.nonce !== "string" || !safeEqual(claims.nonce, nonce)) throw new Error("nonce");
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if ((aud.length > 1 || claims.azp !== undefined) && claims.azp !== r.clientId) throw new Error("azp");
  if (!issuerMatches(r.id, c.doc.issuer, claims)) throw new Error("issuer");
  return claims;
}

/** Is the token's issuer the provider? Google names itself two ways; Microsoft's multi-tenant issuer carries the tenant. */
export function issuerMatches(p: Provider, docIssuer: string, claims: Record<string, unknown>): boolean {
  const iss = String(claims.iss ?? "");
  if (p === "google") return iss === "https://accounts.google.com" || iss === "accounts.google.com";
  if (p === "microsoft")
    return (
      typeof claims.tid === "string" && GUID.test(claims.tid) && iss === docIssuer.replace("{tenantid}", claims.tid)
    );
  return iss === docIssuer;
}

/** The provider's stable id for the person. */
export function subjectOf(p: Provider, docIssuer: string, claims: Record<string, unknown>): string {
  if (typeof claims.sub !== "string" || !claims.sub) throw new Error("no subject");
  if (p === "google") return claims.sub;
  if (p === "microsoft") {
    if (typeof claims.oid !== "string" || !GUID.test(claims.oid)) throw new Error("no oid");
    return `${String(claims.tid).toLowerCase()}|${claims.oid.toLowerCase()}`;
  }
  return `${docIssuer}|${claims.sub}`;
}

const emailOk = (v: unknown): v is string => typeof v === "string" && v.length <= 254 && EMAIL_RE.test(v);

/** An e-mail address the provider vouches for (else null): only such an address finds or creates an account. */
export function verifiedEmail(
  p: Provider,
  cfg: Pick<Settings, "sso_microsoft_tenant">,
  claims: Record<string, unknown>,
): string | null {
  const email = claims.email;
  if (!emailOk(email)) return null;
  const domain = email.split("@")[1].toLowerCase();
  if (p === "google") {
    // Google is authoritative for Gmail addresses and for its Workspace domains (hd)
    if (claims.email_verified !== true) return null;
    const gmail = domain === "gmail.com" || domain === "googlemail.com";
    const hd = typeof claims.hd === "string" ? claims.hd.toLowerCase() : null;
    return gmail || hd === domain ? email : null;
  }
  if (p === "microsoft") {
    // Entra lets tenants put any address into "email" (nOAuth): trusted only when Microsoft says the
    // domain is verified (optional claim xms_edov), or the wiki trusts exactly one tenant
    if (claims.xms_edov === true || claims.xms_edov === "1" || claims.xms_edov === 1) return email;
    const tenant = cfg.sso_microsoft_tenant.toLowerCase();
    return ["common", "organizations", "consumers"].includes(tenant) ? null : email;
  }
  return claims.email_verified === true ? email : null;
}

const domainAllowed = (email: string, cfg: Settings) => {
  const list = cfg.sso_domains
    .toLowerCase()
    .split(/[\s,;]+/)
    .filter(Boolean);
  return !list.length || list.includes(email.split("@")[1].toLowerCase());
};

/** A free username from an e-mail address ("anna.schmidt@…" → "anna.schmidt", "anna.schmidt2", …). */
async function freeUsername(email: string): Promise<string> {
  let base = email
    .split("@")[0]
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ß/g, "ss")
    .replace(/[^A-Za-z0-9_.-]+/g, "")
    .replace(/^[_.-]+/, "")
    .slice(0, 28);
  if (base.length < 3) base = `user${base}`;
  for (let i = 1; i <= 50; i++) {
    const name = i === 1 ? base : `${base}${i}`;
    if (!USERNAME_RE.test(name)) continue;
    if (!(await one(sql`SELECT 1 FROM users WHERE lower(username) = lower(${name})`))) return name;
  }
  return `user${randomToken(6)
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(0, 8)}`;
}

/* ------------------------------------------------------------------ callback */

export type SsoResult =
  | { kind: "session"; token: string; ttl: number; mfa: boolean; next: string }
  | { kind: "done"; to: string }
  | { kind: "error"; code: SsoErrorCode; to: string };

/** Ends a sign-in: checks everything, then signs in, links or confirms. Never throws. */
export async function finishSso(
  p: Provider,
  q: URLSearchParams,
  cookie: string | undefined,
  user: SessionUser | null,
  meta: { ip: string | null; ua: string | null; lang: Lang },
): Promise<SsoResult> {
  const flow = readFlow(cookie);
  const back = (code: SsoErrorCode, f: Flow | null = flow): SsoResult => ({
    kind: "error",
    code,
    to: f && f.m !== "login" ? "/account" : "/login",
  });
  const state = q.get("state");
  if (!flow || flow.p !== p || !state || state.length > 200 || !safeEqual(state, flow.s)) return back("expired", null);
  if (q.get("error")) return back(q.get("error") === "access_denied" ? "cancelled" : "failed");
  const code = q.get("code");
  if (!code || code.length > 4096) return back("failed");
  if (meta.ip && !(await consume(`sso-login:${meta.ip}`, 40, 900))) return back("limit");
  try {
    const cfg = await getSettings();
    const r = await resolve(p, cfg);
    if (!r) return back("unavailable");
    const c = await discover(r);
    const claims = await verifyIdToken(r, c, await exchange(r, c.doc, code, flow.v), flow.n);
    const subject = subjectOf(p, c.doc.issuer, claims);
    const email = emailOk(claims.email) ? claims.email : null;

    if (flow.m !== "login") {
      // linking and confirming belong to the session that started them
      if (!user || user.id !== flow.u || user.sessionHash !== flow.h) return back("session");
      const owner = await one<{ user_id: number }>(
        sql`SELECT user_id FROM user_identities WHERE provider = ${p} AND subject = ${subject}`,
      );
      if (flow.m === "reauth") {
        if (owner?.user_id !== user.id) {
          await audit("sso.failed", user.id, meta.ip, `${p}: other account at confirmation`);
          return back("mismatch");
        }
        await run(
          sql`UPDATE sessions SET reauth_until = ${now() + REAUTH_TTL} WHERE id_hash = ${user.sessionHash} AND user_id = ${user.id}`,
        );
        await run(
          sql`UPDATE user_identities SET last_used_at = ${now()} WHERE provider = ${p} AND subject = ${subject}`,
        );
        await audit("sso.reauth", user.id, meta.ip, r.name);
        return { kind: "done", to: withFlag(flow.r, "sso", "confirmed") };
      }
      if (owner) return owner.user_id === user.id ? { kind: "done", to: "/account?sso=linked" } : back("taken");
      const linked = await tx(async () => {
        const n = (await one<{ n: number }>(sql`SELECT COUNT(*) AS n FROM user_identities WHERE user_id = ${user.id}`))!
          .n;
        if (n >= MAX_IDENTITIES) return false;
        await run(
          sql`INSERT INTO user_identities(user_id, provider, subject, email, created_at, last_used_at)
              VALUES (${user.id}, ${p}, ${subject}, ${email}, ${now()}, ${now()})`,
        );
        return true;
      });
      if (!linked) return back("too-many");
      await audit("sso.linked", user.id, meta.ip, r.name);
      await notifyLinked(user.id, r.name, meta.lang);
      return { kind: "done", to: "/account?sso=linked" };
    }

    // ---- sign-in
    let userId: number | null = null;
    const known = await one<{ user_id: number }>(
      sql`SELECT user_id FROM user_identities WHERE provider = ${p} AND subject = ${subject}`,
    );
    if (known) userId = known.user_id;
    else {
      const vEmail = verifiedEmail(p, cfg, claims);
      const outcome = await tx(async (): Promise<{ id: number; created: boolean } | SsoErrorCode> => {
        if (vEmail && !domainAllowed(vEmail, cfg)) return "domain";
        const existing = vEmail
          ? await one<{ id: number; role: string; disabled: number }>(
              sql`SELECT id, role, disabled FROM users WHERE lower(email) = lower(${vEmail})`,
            )
          : undefined;
        if (existing) {
          if (!cfg.sso_link_email) return "exists";
          if (existing.role === "admin") return "admin";
          if (existing.disabled) return "disabled";
          await run(
            sql`INSERT INTO user_identities(user_id, provider, subject, email, created_at, last_used_at)
                VALUES (${existing.id}, ${p}, ${subject}, ${email}, ${now()}, ${now()})`,
          );
          return { id: existing.id, created: false };
        }
        if (!cfg.sso_create_accounts || !vEmail) return "no-account";
        if (!(await consume("sso-create", 100, 3600))) return "limit";
        const username = await freeUsername(vEmail);
        const t = now();
        const u = await one<{ id: number }>(
          sql`INSERT INTO users(username, email, password_hash, role, created_at, password_changed_at)
              VALUES (${username}, ${vEmail}, '', ${cfg.sso_role}, ${t}, ${t}) RETURNING id`,
        );
        await run(
          sql`INSERT INTO user_identities(user_id, provider, subject, email, created_at, last_used_at)
              VALUES (${u!.id}, ${p}, ${subject}, ${email}, ${t}, ${t})`,
        );
        return { id: u!.id, created: true };
      });
      if (typeof outcome === "string") {
        await audit("sso.failed", null, meta.ip, `${r.name}: ${outcome}`);
        return back(outcome);
      }
      userId = outcome.id;
      if (outcome.created) await audit("user.created_sso", userId, meta.ip, r.name, userId);
      else {
        await audit("sso.linked", userId, meta.ip, `${r.name} (e-mail)`, userId);
        await notifyLinked(userId, r.name, meta.lang);
      }
    }
    const u = await userById(userId);
    if (!u || u.disabled) {
      if (u) await audit("sso.failed", u.id, meta.ip, `${r.name}: disabled`, u.id);
      return back("disabled");
    }
    await run(
      sql`UPDATE user_identities SET last_used_at = ${now()}, email = ${email} WHERE provider = ${p} AND subject = ${subject}`,
    );
    const next = flow.r;
    if (u.totp_enabled) {
      // the second factor still applies; the code is asked for on the sign-in page
      return {
        kind: "session",
        token: await createSession(u.id, "mfa", MFA_TTL, meta.ip, meta.ua),
        ttl: MFA_TTL,
        mfa: true,
        next,
      };
    }
    const ttl = cfg.session_hours * 3600;
    await audit("login.ok", u.id, meta.ip, r.name);
    return {
      kind: "session",
      token: await createSession(u.id, "full", ttl, meta.ip, meta.ua, now() + REAUTH_TTL),
      ttl,
      mfa: false,
      next,
    };
  } catch (e) {
    if (e instanceof SsoError) return back(e.code);
    if (pgCode(e) === "23505") return back("taken");
    if (e instanceof HttpError) {
      console.error(`[sso] ${p}: ${e.message}`);
      return back(e.status === 404 ? "unavailable" : "failed");
    }
    console.error(`[sso] ${p}: sign-in refused (${e instanceof Error ? e.message.slice(0, 120) : "unknown"})`);
    await audit("sso.failed", flow.u ?? null, meta.ip, `${p}: invalid answer`);
    return back("failed");
  }
}

const withFlag = (path: string, k: string, v: string) => `${path}${path.includes("?") ? "&" : "?"}${k}=${v}`;

/** Tells the person's address that a sign-in was linked (a hijacked session can't add one quietly). */
async function notifyLinked(userId: number, provider: string, lang: Lang) {
  if (!(await isMailConfigured())) return;
  const u = await userById(userId);
  if (!u) return;
  const cfg = await getSettings();
  const site = cfg.site_name;
  const t = (x: string, p?: Record<string, string | number>) => translate(lang, x, p);
  const mail = await composeMail({
    lang,
    site,
    heading: t("A sign-in was linked to your account"),
    paragraphs: [
      t("Hello {name},", { name: u.username }),
      t("from now on your {site} account can also be signed in to with {provider}.", { site, provider }),
    ],
    footer: t("If this wasn’t you, remove the sign-in on your account page and contact an administrator right away."),
  });
  void sendMail(u.email, t("{site}: sign-in with {provider} linked", { site, provider }), mail.text, mail.html).catch(
    (e) => console.error("[mail] notice failed:", e?.message),
  );
}

/* ------------------------------------------------------------- settings page */

export const SSO_KEYS = [
  "sso_microsoft_enabled",
  "sso_microsoft_client_id",
  "sso_microsoft_tenant",
  "sso_google_enabled",
  "sso_google_client_id",
  "sso_oidc_enabled",
  "sso_oidc_name",
  "sso_oidc_issuer",
  "sso_oidc_client_id",
  "sso_create_accounts",
  "sso_role",
  "sso_domains",
  "sso_link_email",
] as const;

/** What the settings page shows: the settings, whether each secret is set (never the secret), the redirect URIs. */
export async function ssoSettingsView(cfg?: Settings) {
  const c = cfg ?? (await getSettings());
  const secrets = {} as Record<Provider, boolean>;
  for (const p of PROVIDERS) secrets[p] = await hasSsoSecret(p);
  return {
    sso_microsoft_enabled: c.sso_microsoft_enabled,
    sso_microsoft_client_id: c.sso_microsoft_client_id,
    sso_microsoft_tenant: c.sso_microsoft_tenant,
    sso_google_enabled: c.sso_google_enabled,
    sso_google_client_id: c.sso_google_client_id,
    sso_oidc_enabled: c.sso_oidc_enabled,
    sso_oidc_name: c.sso_oidc_name,
    sso_oidc_issuer: c.sso_oidc_issuer,
    sso_oidc_client_id: c.sso_oidc_client_id,
    sso_create_accounts: c.sso_create_accounts,
    sso_role: c.sso_role,
    sso_domains: c.sso_domains,
    sso_link_email: c.sso_link_email,
    secrets,
    redirect: { microsoft: redirectUri("microsoft"), google: redirectUri("google"), oidc: redirectUri("oidc") },
  };
}

/* ------------------------------------------------------------- account page */

export type Identity = {
  id: number;
  provider: Provider;
  email: string | null;
  created_at: number;
  last_used_at: number | null;
};
export const listIdentities = (userId: number) =>
  all<Identity>(
    sql`SELECT id, provider, email, created_at, last_used_at FROM user_identities WHERE user_id = ${userId} ORDER BY id`,
  );

export async function unlinkIdentity(user: SessionUser, id: number, password: unknown, ip: string | null) {
  await requirePassword(user, password);
  await tx(async () => {
    const row = await one<{ provider: Provider }>(
      sql`SELECT provider FROM user_identities WHERE id = ${id} AND user_id = ${user.id}`,
    );
    if (!row) throw new HttpError(404, "This sign-in is no longer linked.");
    const n = (await one<{ n: number }>(sql`SELECT COUNT(*) AS n FROM user_identities WHERE user_id = ${user.id}`))!.n;
    if (n <= 1 && (await userById(user.id))!.password_hash === "")
      throw new HttpError(
        409,
        "Set a password first: without it and without this sign-in, you couldn’t sign in anymore.",
      );
    await run(sql`DELETE FROM user_identities WHERE id = ${id} AND user_id = ${user.id}`);
    await audit("sso.unlinked", user.id, ip, providerName(row.provider, await getSettings()));
  });
}

/** For the browser: may this person confirm their identity with a provider (no password), and with which? */
export async function identityContext(user: SessionUser) {
  if (user.hasPassword) return { hasPassword: true, reauthUntil: 0, providers: [] };
  const cfg = await getSettings();
  const on = new Set((await enabledProviders(cfg)).map((p) => p.id));
  const mine = [...new Set((await listIdentities(user.id)).map((i) => i.provider))].filter((p) => on.has(p));
  return {
    hasPassword: user.hasPassword,
    reauthUntil: user.reauthUntil,
    providers: mine.map((p) => ({ id: p, name: providerName(p, cfg) })),
  };
}
