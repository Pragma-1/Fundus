"use client";
import { useState, type FormEvent, type ReactNode } from "react";
import { LogIn } from "lucide-react";
import { call } from "@/lib/client-api";
import { Actions, Notice } from "./ui";
import { useT } from "./i18n";
import { ConfirmIdentity, useIdentity } from "./identity";

type P = "microsoft" | "google" | "oidc";
export type SsoView = {
  sso_microsoft_enabled: boolean;
  sso_microsoft_client_id: string;
  sso_microsoft_tenant: string;
  sso_google_enabled: boolean;
  sso_google_client_id: string;
  sso_oidc_enabled: boolean;
  sso_oidc_name: string;
  sso_oidc_issuer: string;
  sso_oidc_client_id: string;
  sso_create_accounts: boolean;
  sso_role: "viewer" | "editor";
  sso_domains: string;
  sso_link_email: boolean;
  secrets: Record<P, boolean>;
  redirect: Record<P, string>;
};

/** Settings → Security: sign-in with Microsoft, Google or another provider (the owner decides, with the password). */
export function SsoSettings({ initial, isOwner }: { initial: SsoView; isOwner: boolean }) {
  const t = useT();
  const [saved, setSaved] = useState(initial);
  const [f, setF] = useState(initial);
  const [secret, setSecret] = useState<Record<P, string>>({ microsoft: "", google: "", oidc: "" });
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { ready } = useIdentity(password);
  const keys = Object.keys(initial).filter((k) => k.startsWith("sso_")) as (keyof SsoView & `sso_${string}`)[];
  const changed = keys.some((k) => f[k] !== saved[k]) || Object.values(secret).some(Boolean);
  const set = <K extends keyof SsoView>(k: K, v: SsoView[K]) => setF({ ...f, [k]: v });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const body: Record<string, unknown> = { password };
    for (const k of keys) if (f[k] !== saved[k]) body[k] = f[k];
    for (const p of ["microsoft", "google", "oidc"] as P[]) if (secret[p]) body[`secret_${p}`] = secret[p];
    const r = await call<SsoView>("/api/settings/sso", "PUT", body);
    setBusy(false);
    if (r.ok) {
      setSaved(r.data);
      setF(r.data);
      setSecret({ microsoft: "", google: "", oidc: "" });
      setPassword("");
      setMsg({ ok: true, text: t("Saved.") });
    } else setMsg({ ok: false, text: t(r.data.error ?? "Something went wrong.") });
  };

  const text = (k: keyof SsoView & `sso_${string}`, label: string, hint?: string, placeholder?: string) => (
    <div className="field">
      <label htmlFor={`sso-${k}`}>{label}</label>
      <input
        id={`sso-${k}`}
        className="input"
        value={String(f[k])}
        disabled={!isOwner}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        maxLength={k === "sso_domains" ? 500 : 300}
        onChange={(e) => set(k, e.target.value as never)}
      />
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
  const secretField = (p: P) => (
    <div className="field">
      <label htmlFor={`sso-secret-${p}`}>{t("Client secret")}</label>
      <input
        id={`sso-secret-${p}`}
        className="input"
        type="password"
        value={secret[p]}
        disabled={!isOwner}
        autoComplete="new-password"
        placeholder={saved.secrets[p] ? t("unchanged") : ""}
        maxLength={512}
        onChange={(e) => setSecret({ ...secret, [p]: e.target.value })}
      />
    </div>
  );
  const box = (p: P, name: string, children: ReactNode) => (
    <fieldset className="sso-provider">
      <legend>
        <label className="check">
          <input
            type="checkbox"
            checked={f[`sso_${p}_enabled`]}
            disabled={!isOwner}
            onChange={(e) => set(`sso_${p}_enabled`, e.target.checked)}
          />{" "}
          {name}
        </label>
      </legend>
      <p className="hint">
        {t("Redirect URI to register with the provider:")} <code className="sso-uri">{f.redirect[p]}</code>
      </p>
      {children}
    </fieldset>
  );

  return (
    <form className="panel" onSubmit={submit}>
      <h2 className="section-title">
        <LogIn size={18} aria-hidden /> {t("Sign-in with Microsoft, Google …")}
      </h2>
      <p className="hint">
        {t(
          "People can sign in with their Microsoft, Google or other account instead of a password (OpenID Connect). Register the wiki as an app with the provider (a web app with the redirect URI below) and enter the client ID and secret here. Each person links their sign-in on their account page; two-factor authentication still applies.",
        )}
      </p>
      {!isOwner && <Notice>{t("Only the owner can change how people sign in.")}</Notice>}
      {msg && <Notice kind={msg.ok ? "info" : "error"}>{msg.text}</Notice>}
      {box(
        "microsoft",
        "Microsoft",
        <>
          {text("sso_microsoft_client_id", t("Application (client) ID"))}
          {secretField("microsoft")}
          {text(
            "sso_microsoft_tenant",
            t("Tenant"),
            t(
              "The directory (tenant) ID or one of its domains — only accounts of that organisation. “organizations”: every work or school account, “common”: personal Microsoft accounts too.",
            ),
          )}
        </>,
      )}
      {box(
        "google",
        "Google",
        <>
          {text("sso_google_client_id", t("Client ID"))}
          {secretField("google")}
        </>,
      )}
      {box(
        "oidc",
        f.sso_oidc_name || t("Other provider (OpenID Connect)"),
        <>
          {text("sso_oidc_name", t("Name on the sign-in button"), undefined, "Authentik, Keycloak …")}
          {text(
            "sso_oidc_issuer",
            t("Issuer"),
            t("The provider’s address (HTTPS), as in its /.well-known/openid-configuration."),
            "https://auth.example.org/application/o/wiki",
          )}
          {text("sso_oidc_client_id", t("Client ID"))}
          {secretField("oidc")}
        </>,
      )}
      <fieldset className="sso-provider">
        <legend>{t("New and existing accounts")}</legend>
        <label className="check">
          <input
            type="checkbox"
            checked={f.sso_create_accounts}
            disabled={!isOwner}
            onChange={(e) => set("sso_create_accounts", e.target.checked)}
          />{" "}
          {t("Create an account at the first sign-in")}
        </label>
        <div className="field">
          <label htmlFor="sso-role">{t("Role of new accounts")}</label>
          <select
            id="sso-role"
            className="input"
            value={f.sso_role}
            disabled={!isOwner}
            onChange={(e) => set("sso_role", e.target.value === "editor" ? "editor" : "viewer")}
          >
            <option value="viewer">{t("Viewer")}</option>
            <option value="editor">{t("Editor")}</option>
          </select>
        </div>
        {text(
          "sso_domains",
          t("Only these e-mail domains"),
          t("Separated by commas, e.g. example.org. Empty: any address the provider has verified."),
          "example.org",
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={f.sso_link_email}
            disabled={!isOwner}
            onChange={(e) => set("sso_link_email", e.target.checked)}
          />{" "}
          {t("Link existing accounts by their e-mail address")}
        </label>
        <p className="hint">
          {t(
            "Only addresses the provider has verified count. Administrator accounts are never linked this way — they link their sign-in on their account page. Without these options, a sign-in works only after the person linked it themselves.",
          )}
        </p>
        {f.sso_create_accounts && !f.sso_domains.trim() && (
          <Notice kind="error">
            {t(
              "Without a domain, anyone with an account at the provider can create an account here (for Google: anyone with a Google account).",
            )}
          </Notice>
        )}
      </fieldset>
      {isOwner && changed && (
        <>
          <ConfirmIdentity id="sso-pw" label={t("Your password")} value={password} onChange={setPassword} />
          <Actions>
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                setF(saved);
                setSecret({ microsoft: "", google: "", oidc: "" });
              }}
            >
              {t("Discard")}
            </button>
            <button className="btn" disabled={busy || !ready}>
              {busy ? t("Saving…") : t("Save")}
            </button>
          </Actions>
        </>
      )}
    </form>
  );
}
