import "./setup-env";
import https from "node:https";
import { rootCertificates } from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as auth from "@/lib/auth";
import { db, addUser } from "./pg";
import { updateSettings } from "@/lib/settings";
import {
  enabledProviders,
  finishSso,
  issuerMatches,
  listIdentities,
  setSsoSecret,
  startSso,
  subjectOf,
  unlinkIdentity,
  verifiedEmail,
  type Mode,
} from "@/lib/sso";
import { exportUserData, eraseUser, updateUser } from "@/lib/admin";
import { recordLayout, TABLES } from "@/lib/backup";
import { queryAudit } from "@/lib/audit";
import { startOidcMock, type OidcMock } from "./oidc-mock.mjs";

const PW = "amber-quill-lantern-47";
const META = { ip: null, ua: "test", lang: "de" as const };
let mock: OidcMock;
let owner: number;

const sessionOf = async (token: string) => (await auth.resolveSession(token))!;
const ownerSession = async () => {
  const r = await auth.attemptLogin("chef", PW, null, null);
  if (r.status !== "ok") throw new Error("login");
  return sessionOf(r.token);
};
/** A whole round trip: start, the browser at the provider, back at the wiki. */
async function flow(mode: Mode, user: auth.SessionUser | null = null, finishAs: auth.SessionUser | null = user) {
  const { url, cookie } = await startSso("oidc", mode, { user, ip: null, next: "/w/welcome" });
  const back = new URL((await mock.authorize(url))!);
  return { r: await finishSso("oidc", back.searchParams, cookie, finishAs, META), url, cookie, back };
}

beforeAll(async () => {
  mock = await startOidcMock();
  // this process trusts the test provider's certificate (the server gets NODE_EXTRA_CA_CERTS in e2e)
  https.globalAgent.options.ca = [...rootCertificates, mock.cert.toString()];
  owner = await auth.setupAdmin((await auth.ensureSetupToken())!, "chef", "chef@example.org", PW, null);
});
afterAll(async () => {
  await mock.close();
});

describe("sign-in with a provider", () => {
  it("is off until complete: no button, no flow", async () => {
    expect(await enabledProviders()).toEqual([]);
    await expect(startSso("oidc", "login", { ip: null })).rejects.toThrow(/not available/);
    await updateSettings({
      sso_oidc_enabled: true,
      sso_oidc_name: "Testanbieter",
      sso_oidc_issuer: mock.base,
      sso_oidc_client_id: mock.clientId,
    });
    expect(await enabledProviders()).toEqual([]); // no secret yet
    await setSsoSecret("oidc", mock.clientSecret);
    expect(await enabledProviders()).toEqual([{ id: "oidc", name: "Testanbieter" }]);
  });

  it("asks the provider for the code flow with PKCE, state and nonce; the cookie holds no readable secret", async () => {
    const { url, cookie } = await startSso("oidc", "login", { ip: null, next: "https://evil.example/" });
    const u = new URL(url);
    expect(u.origin).toBe(mock.base);
    expect(u.searchParams.get("response_type")).toBe("code");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("redirect_uri")).toBe("http://localhost:3000/api/auth/sso/oidc/callback");
    expect(u.searchParams.get("state")!.length).toBeGreaterThanOrEqual(32);
    expect(u.searchParams.get("nonce")!.length).toBeGreaterThanOrEqual(32);
    expect(u.searchParams.get("scope")).toBe("openid profile email");
    expect(cookie).not.toContain(u.searchParams.get("state")!);
    expect(cookie).toMatch(/^v1\./);
  });

  it("an unknown person is refused; nothing is created", async () => {
    const { r } = await flow("login");
    expect(r).toEqual({ kind: "error", code: "no-account", to: "/login" });
    expect(await listIdentities(owner)).toEqual([]);
    expect((await queryAudit({ q: "sso.failed" })).rows.map((a) => a.detail)).toEqual(["Testanbieter: no-account"]);
  });

  it("linking needs the session that started it; then signing in works (and counts as freshly confirmed)", async () => {
    const me = await ownerSession();
    const other = await sessionOf((await auth.createSession(owner, "full", 3600, null, null)) as string);
    expect((await flow("link", me, other)).r).toMatchObject({ kind: "error", code: "session" });
    expect((await flow("link", me, null)).r).toMatchObject({ kind: "error", code: "session" });
    expect((await flow("link", me)).r).toEqual({ kind: "done", to: "/account?sso=linked" });
    expect((await listIdentities(owner)).map((i) => [i.provider, i.email])).toEqual([["oidc", "anna@example.org"]]);
    const { r } = await flow("login");
    expect(r).toMatchObject({ kind: "session", mfa: false, next: "/w/welcome" });
    const s = await sessionOf((r as { token: string }).token);
    expect(s.id).toBe(owner);
    expect(s.reauthUntil).toBeGreaterThan(Math.floor(Date.now() / 1000));
    // the same sign-in can't be linked to a second account
    const bob = await addUser("bob", "editor");
    const bs = await sessionOf(await auth.createSession(bob, "full", 3600, null, null));
    expect((await flow("link", bs)).r).toMatchObject({ kind: "error", code: "taken" });
  });

  it("a forged, stale or foreign answer never signs anyone in", async () => {
    const { url, cookie } = await startSso("oidc", "login", { ip: null });
    const back = new URL((await mock.authorize(url))!);
    const q = (patch: Record<string, string | null>) => {
      const p = new URLSearchParams(back.searchParams);
      for (const [k, v] of Object.entries(patch))
        if (v === null) p.delete(k);
        else p.set(k, v);
      return p;
    };
    const expired = { kind: "error", code: "expired", to: "/login" };
    expect(await finishSso("oidc", q({ state: "x".repeat(32) }), cookie, null, META)).toEqual(expired);
    expect(await finishSso("oidc", q({ state: null }), cookie, null, META)).toEqual(expired);
    expect(await finishSso("oidc", q({}), undefined, null, META)).toEqual(expired);
    expect(await finishSso("oidc", q({}), cookie.slice(0, -4) + "AAAA", null, META)).toEqual(expired);
    expect(await finishSso("google", q({}), cookie, null, META)).toEqual(expired); // another provider's callback
    expect(await finishSso("oidc", q({ code: null, error: "access_denied" }), cookie, null, META)).toMatchObject({
      code: "cancelled",
    });
    // the real answer works once; the code can't be used again
    expect((await finishSso("oidc", q({}), cookie, null, META)).kind).toBe("session");
    expect(await finishSso("oidc", q({}), cookie, null, META)).toMatchObject({ code: "failed" });
  });

  it("checks the ID token: signature, algorithm, issuer, audience, expiry, nonce", async () => {
    const now = Math.floor(Date.now() / 1000);
    const cases: [Partial<OidcMock>, string][] = [
      [{ sign: "other" }, "unpublished key"],
      [{ sign: "none" }, "alg none"],
      [{ sign: "hs256" }, "HMAC with the client secret"],
      [{ tamper: (c) => ({ ...c, iss: "https://evil.example" }) }, "issuer"],
      [{ tamper: (c) => ({ ...c, aud: "other-client" }) }, "audience"],
      [{ tamper: (c) => ({ ...c, aud: [c.aud as string, "other"], azp: "other" }) }, "azp"],
      [{ tamper: (c) => ({ ...c, exp: now - 600, iat: now - 900 }) }, "expired"],
      [{ tamper: (c) => ({ ...c, iat: now - 3600, exp: now + 300 }) }, "old"],
      [{ tamper: (c) => ({ ...c, nonce: "replayed-nonce" }) }, "nonce"],
      [{ tamper: (c) => ({ ...c, nonce: undefined }) }, "no nonce"],
      [{ tamper: (c) => ({ ...c, sub: "" }) }, "no subject"],
    ];
    for (const [k, what] of cases) {
      Object.assign(mock, { sign: "ok", tamper: null }, k);
      const before = (await db().prepare("SELECT COUNT(*) AS n FROM sessions").get())!.n;
      const { r } = await flow("login");
      expect(r, what).toMatchObject({ kind: "error", code: "failed" });
      expect((await db().prepare("SELECT COUNT(*) AS n FROM sessions").get())!.n, what).toBe(before);
    }
    Object.assign(mock, { sign: "ok", tamper: null });
    expect((await flow("login")).r.kind).toBe("session");
  });

  it("new accounts only when allowed, for verified addresses of the allowed domains", async () => {
    mock.user = { sub: "new-1", email: "neu@example.org", email_verified: true };
    expect((await flow("login")).r).toMatchObject({ code: "no-account" });
    await updateSettings({ sso_create_accounts: true, sso_domains: "example.org", sso_role: "viewer" });
    mock.user = { sub: "new-1", email: "neu@example.org", email_verified: false };
    expect((await flow("login")).r).toMatchObject({ code: "no-account" }); // unverified address: no account
    mock.user = { sub: "new-2", email: "fremd@other.example", email_verified: true };
    expect((await flow("login")).r).toMatchObject({ code: "domain" });
    mock.user = { sub: "new-1", email: "neu@example.org", email_verified: true };
    const { r } = await flow("login");
    expect(r.kind).toBe("session");
    const s = await sessionOf((r as { token: string }).token);
    expect(s).toMatchObject({ username: "neu", email: "neu@example.org", role: "viewer", hasPassword: false });
    // no password: the password form can't get in, whatever is typed
    expect((await auth.attemptLogin("neu", "", null, null)).status).toBe("fail");
    expect((await auth.attemptLogin("neu@example.org", "anything-at-all", null, null)).status).toBe("fail");
    // a second sign-in with the same address but another id gets a fresh account name
    mock.user = { sub: "new-3", email: "Neu@Example.org", email_verified: true };
    expect((await flow("login")).r).toMatchObject({ code: "exists" }); // linking by address is off
  });

  it("linking by address: only verified, never administrators, never disabled accounts", async () => {
    await updateSettings({ sso_link_email: true });
    await addUser("carla", "editor");
    mock.user = { sub: "carla-1", email: "carla@example.com", email_verified: true };
    await updateSettings({ sso_domains: "" });
    const r = (await flow("login")).r;
    expect(r.kind).toBe("session");
    expect((await sessionOf((r as { token: string }).token)).username).toBe("carla");
    mock.user = { sub: "chef-2", email: "chef@example.org", email_verified: true };
    expect((await flow("login")).r).toMatchObject({ code: "admin" });
    const dora = await addUser("dora", "viewer");
    await db().prepare("UPDATE users SET disabled = 1 WHERE id = ?").run(dora);
    mock.user = { sub: "dora-1", email: "dora@example.com", email_verified: true };
    expect((await flow("login")).r).toMatchObject({ code: "disabled" });
    // a linked person whose account was disabled later can't sign in either
    await db().prepare("UPDATE users SET disabled = 1 WHERE username = 'carla'").run();
    mock.user = { sub: "carla-1", email: "carla@example.com", email_verified: true };
    expect((await flow("login")).r).toMatchObject({ code: "disabled" });
    await updateSettings({ sso_link_email: false, sso_create_accounts: false });
  });

  it("accounts without a password confirm sensitive changes with the provider", async () => {
    mock.user = { sub: "new-1", email: "neu@example.org", email_verified: true };
    let s = await sessionOf(((await flow("login")).r as { token: string }).token);
    await expect(auth.requirePassword(s, "")).resolves.toBeUndefined(); // just signed in
    await db().prepare("UPDATE sessions SET reauth_until = 0 WHERE id_hash = ?").run(s.sessionHash);
    s = await sessionOf(await auth.createSession(s.id, "full", 3600, null, null));
    await expect(auth.requirePassword(s, "")).rejects.toMatchObject({ status: 403, field: "reauth" });
    await expect(auth.requirePassword(s, "guess")).rejects.toMatchObject({ field: "reauth" });
    // confirming with another provider account doesn't count
    mock.user = { sub: "someone-else", email: "x@example.org", email_verified: true };
    await db()
      .prepare("INSERT INTO user_identities(user_id, provider, subject, created_at) VALUES (?, 'oidc', ?, 0)")
      .run(owner, `${mock.base}|someone-else`);
    expect((await flow("reauth", s)).r).toMatchObject({ code: "mismatch", to: "/account" });
    await expect(auth.requirePassword(s, "")).rejects.toMatchObject({ field: "reauth" });
    mock.user = { sub: "new-1", email: "neu@example.org", email_verified: true };
    expect((await flow("reauth", s)).r).toEqual({ kind: "done", to: "/w/welcome?sso=confirmed" });
    await expect(auth.requirePassword(s, "")).resolves.toBeUndefined();
    // the only sign-in can't be removed while there is no password
    const [ident] = await listIdentities(s.id);
    await expect(unlinkIdentity(s, ident.id, "", null)).rejects.toMatchObject({ status: 409 });
    // a first password, confirmed with the provider; then it works like any other account
    await auth.changePassword(s, "", "river-stone-orchard-81", null);
    expect((await auth.attemptLogin("neu", "river-stone-orchard-81", null, null)).status).toBe("ok");
    s = await sessionOf(await auth.createSession(s.id, "full", 3600, null, null));
    expect(s.hasPassword).toBe(true);
    await expect(auth.requirePassword(s, "")).rejects.toMatchObject({ field: "password" });
    await unlinkIdentity(s, ident.id, "river-stone-orchard-81", null);
    expect(await listIdentities(s.id)).toEqual([]);
  });

  it("two-factor still applies after a sign-in with a provider", async () => {
    await db().prepare("UPDATE users SET totp_enabled = 1 WHERE id = ?").run(owner);
    mock.user = { sub: "user-1", email: "anna@example.org", email_verified: true };
    const { r } = await flow("login");
    expect(r).toMatchObject({ kind: "session", mfa: true });
    expect(await auth.resolveSession((r as { token: string }).token)).toBeNull(); // only the code step
    await db().prepare("UPDATE users SET totp_enabled = 0 WHERE id = ?").run(owner);
  });

  it("an administrator can remove someone's sign-ins; erasure, export and backups know about them", async () => {
    const neu = Number((await db().prepare("SELECT id FROM users WHERE username = 'neu'").get())!.id);
    await db()
      .prepare("INSERT INTO user_identities(user_id, provider, subject, created_at) VALUES (?, 'google', 'g-1', 0)")
      .run(neu);
    const data = await exportUserData(neu, 2);
    expect(data.account.linked_sign_ins.map((i) => i.provider)).toEqual(["google"]);
    expect(data.account.has_password).toBe(true);
    await updateUser(owner, neu, { action: "remove_sign_ins" }, null);
    expect(await listIdentities(neu)).toEqual([]);
    await db()
      .prepare("INSERT INTO user_identities(user_id, provider, subject, created_at) VALUES (?, 'google', 'g-2', 0)")
      .run(neu);
    await eraseUser(neu, "self");
    expect((await db().prepare("SELECT COUNT(*) AS n FROM user_identities WHERE subject = 'g-2'").get())!.n).toBe(0);
    expect(TABLES.user_identities).toContain("subject");
    // a backup from before this version (no such table) still restores
    const { user_identities: _, ...older } = TABLES;
    expect(() => recordLayout(older)).not.toThrow();
  });
});

describe("provider rules (Microsoft, Google)", () => {
  const tid = "0c8f0b2e-1111-4a4a-9b9b-123456789abc";
  const oid = "11111111-2222-4333-8444-555555555555";
  it("Microsoft: the tenant is part of the issuer and of the id; e-mail only when vouched for", () => {
    const doc = "https://login.microsoftonline.com/{tenantid}/v2.0";
    const ok = { iss: `https://login.microsoftonline.com/${tid}/v2.0`, tid, oid, sub: "pairwise" };
    expect(issuerMatches("microsoft", doc, ok)).toBe(true);
    expect(issuerMatches("microsoft", doc, { ...ok, tid: "9188040d-6c67-4c5b-b112-36a304b66dad" })).toBe(false);
    expect(issuerMatches("microsoft", doc, { ...ok, tid: "../evil" })).toBe(false);
    expect(issuerMatches("microsoft", `https://login.microsoftonline.com/${tid}/v2.0`, ok)).toBe(true);
    expect(subjectOf("microsoft", doc, ok)).toBe(`${tid}|${oid}`);
    expect(() => subjectOf("microsoft", doc, { ...ok, oid: undefined })).toThrow();
    const claims = { email: "victim@example.org" };
    // nOAuth: in a multi-tenant setup any tenant could put any address into "email"
    expect(verifiedEmail("microsoft", { sso_microsoft_tenant: "organizations" }, claims)).toBeNull();
    expect(verifiedEmail("microsoft", { sso_microsoft_tenant: "common" }, claims)).toBeNull();
    expect(verifiedEmail("microsoft", { sso_microsoft_tenant: "common" }, { ...claims, xms_edov: true })).toBe(
      "victim@example.org",
    );
    expect(verifiedEmail("microsoft", { sso_microsoft_tenant: tid }, claims)).toBe("victim@example.org");
  });
  it("Google: verified Gmail or Workspace addresses only", () => {
    expect(issuerMatches("google", "", { iss: "accounts.google.com" })).toBe(true);
    expect(issuerMatches("google", "", { iss: "https://accounts.google.com.evil" })).toBe(false);
    const g = (c: Record<string, unknown>) => verifiedEmail("google", { sso_microsoft_tenant: "" }, c);
    expect(g({ email: "a@gmail.com", email_verified: true })).toBe("a@gmail.com");
    expect(g({ email: "a@gmail.com", email_verified: false })).toBeNull();
    expect(g({ email: "a@firma.de", email_verified: true, hd: "firma.de" })).toBe("a@firma.de");
    expect(g({ email: "a@firma.de", email_verified: true })).toBeNull(); // a Google account with a foreign address
    expect(g({ email: "a@firma.de", email_verified: true, hd: "andere.de" })).toBeNull();
    expect(g({ email: "not an address", email_verified: true })).toBeNull();
  });
});
