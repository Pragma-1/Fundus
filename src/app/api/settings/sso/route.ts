import { api, json } from "@/lib/api";
import { audit } from "@/lib/audit";
import { assertOwnerPassword } from "@/lib/backup-auth";
import { getSettings, updateSettings, type Settings } from "@/lib/settings";
import {
  checkIssuer,
  CLIENT_ID_RE,
  hasSsoSecret,
  MS_TENANT_RE,
  PROVIDERS,
  setSsoSecret,
  SSO_KEYS as KEYS,
  ssoSettingsView as view,
  type Provider,
} from "@/lib/sso";
import { HttpError } from "@/lib/validate";
export const dynamic = "force-dynamic";

/** Sign-in with Microsoft, Google, another provider: what's set (administrators see it, never the secrets). */
export const GET = api("admin", async () => json(await view()));

/**
 * Changing who may sign in how is the owner's decision, with the password: a provider controls
 * who gets into the wiki.
 */
export const PUT = api("admin", async ({ body, user, ip }) => {
  const b = { ...(await body()) };
  await assertOwnerPassword(user, b.password);
  delete b.password;
  const secrets: Partial<Record<Provider, string | null>> = {};
  for (const p of PROVIDERS) {
    const k = `secret_${p}`;
    if (!Object.hasOwn(b, k)) continue;
    const v = b[k];
    delete b[k];
    if (v !== null && (typeof v !== "string" || !v.trim() || v.length > 512 || /[\u0000-\u001f\u007f]/.test(v)))
      throw new HttpError(400, "Enter the client secret as it is shown by the provider.", k);
    secrets[p] = v === null ? null : v.trim();
  }
  for (const k of Object.keys(b))
    if (!(KEYS as readonly string[]).includes(k)) throw new HttpError(400, `Unknown setting: ${k}`);
  const cur = await getSettings();
  const next = { ...cur, ...b } as Settings;
  for (const [k, re] of [
    ["sso_microsoft_client_id", CLIENT_ID_RE],
    ["sso_google_client_id", CLIENT_ID_RE],
    ["sso_oidc_client_id", CLIENT_ID_RE],
  ] as const)
    if (typeof b[k] === "string" && b[k] !== "" && !re.test(b[k] as string))
      throw new HttpError(400, "Enter the client ID as it is shown by the provider.", k);
  if (typeof b.sso_microsoft_tenant === "string" && !MS_TENANT_RE.test(b.sso_microsoft_tenant.trim()))
    throw new HttpError(
      400,
      "Tenant: its ID, a domain of it, or organizations, common or consumers.",
      "sso_microsoft_tenant",
    );
  if (typeof b.sso_domains === "string") {
    const list = b.sso_domains
      .toLowerCase()
      .split(/[\s,;]+/)
      .filter(Boolean);
    if (
      list.length > 50 ||
      list.some((d) => !/^(?=.{4,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9-]{1,63})+$/.test(d))
    )
      throw new HttpError(400, "Domains: e-mail domains like example.org, separated by commas.", "sso_domains");
    b.sso_domains = list.join(", ");
  }
  // switched on only when complete
  for (const p of PROVIDERS) {
    if (!next[`sso_${p}_enabled`]) continue;
    const hasSecret = Object.hasOwn(secrets, p) ? secrets[p] !== null : await hasSsoSecret(p);
    if (!next[`sso_${p}_client_id`] || !hasSecret)
      throw new HttpError(400, "Enter the client ID and the client secret before switching the sign-in on.");
    if (p === "oidc" && !next.sso_oidc_issuer)
      throw new HttpError(400, "Enter the provider’s address (issuer) first.", "sso_oidc_issuer");
  }
  if (Object.keys(b).length) {
    const r = await updateSettings(b);
    if (!r.ok) throw new HttpError(400, r.error);
  }
  for (const [p, v] of Object.entries(secrets)) await setSsoSecret(p as Provider, v);
  const after = await getSettings();
  // another provider must answer under the address given, as that provider (checked after saving,
  // so the error names what's wrong; it stays switched off until it works)
  if (after.sso_oidc_enabled && (b.sso_oidc_issuer !== undefined || b.sso_oidc_enabled === true)) {
    try {
      await checkIssuer(after.sso_oidc_issuer);
    } catch (e) {
      await updateSettings({ sso_oidc_enabled: false });
      throw e instanceof HttpError ? e : new HttpError(502, "The sign-in provider can’t be reached.");
    }
  }
  const detail = [
    ...Object.entries(b).map(([k, v]) => `${k}=${JSON.stringify(v)}`),
    ...Object.entries(secrets).map(([p, v]) => `${p} secret ${v ? "(set)" : "(removed)"}`),
  ];
  await audit("admin.settings_changed", user!.id, ip, `sign-in: ${detail.join(", ")}`.slice(0, 1000));
  return json(await view());
});
