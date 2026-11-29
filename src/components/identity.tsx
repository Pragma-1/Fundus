"use client";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { CheckCircle2, ShieldCheck } from "lucide-react";
import { call } from "@/lib/client-api";
import { useT } from "./i18n";
import { Field, Notice, PasswordInput } from "./ui";

/*
 * Confirming it's you before a sensitive change: with the password — or, for an account made by a
 * sign-in with Microsoft, Google … (no password), by signing in with that provider again. The
 * server decides either way; this only shows the right field.
 */

export type IdentityInfo = {
  hasPassword: boolean;
  /** until when the current session counts as freshly confirmed (unix seconds) */
  reauthUntil: number;
  /** the server's clock when the page was made (so the first render matches) */
  now: number;
  providers: { id: string; name: string }[];
};
const Ctx = createContext<IdentityInfo>({ hasPassword: true, reauthUntil: 0, now: 0, providers: [] });

export function IdentityProvider({ value, children }: { value: IdentityInfo; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Whether the confirmation is there: a password typed in, or a fresh sign-in with the provider. */
export function useIdentity(password: string): { ready: boolean; hasPassword: boolean } {
  const info = useContext(Ctx);
  const [fresh, setFresh] = useState(info.reauthUntil > info.now);
  useEffect(() => {
    if (info.hasPassword || info.reauthUntil <= info.now) return;
    // runs out a little early rather than late (clocks differ)
    const ms = (info.reauthUntil - info.now - 5) * 1000;
    const h = setTimeout(() => setFresh(false), Math.max(0, ms));
    return () => clearTimeout(h);
  }, [info]);
  return { ready: info.hasPassword ? password.length > 0 : fresh, hasPassword: info.hasPassword };
}

/** The password field — or, without a password, "Confirm with Microsoft" (and back to this page). */
export function ConfirmIdentity({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const t = useT();
  const info = useContext(Ctx);
  const { ready } = useIdentity(value);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (info.hasPassword)
    return (
      <Field id={id} label={label}>
        <PasswordInput id={id} value={value} onChange={onChange} autoComplete="current-password" />
      </Field>
    );
  const go = async (provider: string) => {
    setBusy(true);
    setError(null);
    const r = await call<{ url: string }>("/api/account/sso/reauth", "POST", {
      provider,
      next: window.location.pathname + window.location.search,
    });
    if (r.ok && typeof r.data.url === "string") window.location.assign(r.data.url);
    else {
      setBusy(false);
      setError(t(r.data.error ?? "Something went wrong."));
    }
  };
  return (
    <div className="field reauth" id={id}>
      <span className="label-text">{t("Confirm it’s you")}</span>
      {error && <Notice kind="error">{error}</Notice>}
      {ready ? (
        <p className="reauth-ok">
          <CheckCircle2 size={16} aria-hidden /> {t("Confirmed — for a few minutes, no password is needed here.")}
        </p>
      ) : info.providers.length ? (
        <>
          <div className="row">
            {info.providers.map((p) => (
              <button key={p.id} type="button" className="btn ghost sm" disabled={busy} onClick={() => void go(p.id)}>
                <ShieldCheck size={15} aria-hidden />
                {t("Confirm with {provider}", { provider: p.name })}
              </button>
            ))}
          </div>
          <span className="hint">
            {t("Sign in with your provider once more — afterwards you come back to this page.")}
          </span>
        </>
      ) : (
        <span className="hint">
          {t(
            "Your account has no password, and no sign-in it is linked to is switched on. Ask an administrator to set a password for you.",
          )}
        </span>
      )}
    </div>
  );
}
