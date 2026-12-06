"use client";
import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Link2, LogIn, Unlink } from "lucide-react";
import { call } from "@/lib/client-api";
import { Actions, Notice } from "./ui";
import { useDate, useT } from "./i18n";
import { ConfirmIdentity, useIdentity } from "./identity";

export type SignInsProps = {
  linked: {
    id: number;
    provider: string;
    name: string;
    email: string | null;
    created_at: number;
    last_used_at: number | null;
  }[];
  /** providers that are switched on */
  available: { id: string; name: string }[];
  /** how a sign-in with a provider ended (already translated) */
  notice: { ok: boolean; text: string } | null;
};

/**
 * The account page's "Sign-in with Microsoft, Google …": what's linked, link another, remove one.
 * Without a provider set up it says so (and where the owner sets one up).
 */
export function SignInsPanel({ linked, available, notice, isOwner = false }: SignInsProps & { isOwner?: boolean }) {
  const t = useT();
  const date = useDate();
  const router = useRouter();
  const [action, setAction] = useState<{ link: string } | { remove: number } | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { ready } = useIdentity(password);
  const close = () => {
    setAction(null);
    setPassword("");
    setError(null);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!action) return;
    setBusy(true);
    setError(null);
    if ("link" in action) {
      const r = await call<{ url: string }>("/api/account/sso/link", "POST", { provider: action.link, password });
      if (r.ok && typeof r.data.url === "string") {
        window.location.assign(r.data.url);
        return;
      }
      setBusy(false);
      setError(t(r.data.error ?? "Something went wrong."));
      return;
    }
    const r = await call(`/api/account/sso/${action.remove}`, "DELETE", { password });
    setBusy(false);
    if (r.ok) {
      close();
      router.refresh();
    } else setError(t(r.data.error ?? "Something went wrong."));
  };
  const form = (label: string, danger: boolean) => (
    <form onSubmit={submit} className="sso-confirm">
      {error && <Notice kind="error">{error}</Notice>}
      <ConfirmIdentity id="sso-pw" label={t("Confirm with your password")} value={password} onChange={setPassword} />
      <Actions>
        <button type="button" className="btn ghost sm" onClick={close}>
          {t("Cancel")}
        </button>
        <button className={`btn sm${danger ? " danger solid" : ""}`} disabled={busy || !ready}>
          {busy ? t("Checking…") : label}
        </button>
      </Actions>
    </form>
  );
  return (
    <section className="panel">
      <h2 className="section-title">
        <LogIn size={18} aria-hidden /> {t("Sign-in with other accounts")}
      </h2>
      {notice && <Notice kind={notice.ok ? "info" : "error"}>{notice.text}</Notice>}
      <p className="hint">
        {t(
          "Sign in with your Microsoft, Google or other account instead of your password. Two-factor authentication still applies.",
        )}
      </p>
      {linked.length > 0 ? (
        <ul className="sso-list">
          {linked.map((i) => (
            <li key={i.id}>
              <div>
                <strong>{i.name}</strong>
                {i.email && <span className="hint"> · {i.email}</span>}
                <div className="hint">
                  {t("Linked {date}", { date: date(i.created_at) })}
                  {i.last_used_at ? ` · ${t("last used {date}", { date: date(i.last_used_at) })}` : ""}
                </div>
              </div>
              {!(action && "remove" in action && action.remove === i.id) && (
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={() => {
                    close();
                    setAction({ remove: i.id });
                  }}
                >
                  <Unlink size={15} aria-hidden />
                  {t("Remove")}
                </button>
              )}
              {action && "remove" in action && action.remove === i.id && form(t("Remove sign-in"), true)}
            </li>
          ))}
        </ul>
      ) : available.length > 0 ? (
        <p>{t("No sign-in is linked yet.")}</p>
      ) : null}
      {available.length === 0 && (
        <p className="hint sso-none">
          {t("No sign-in with other accounts is set up in this wiki yet.")}{" "}
          {isOwner ? (
            <Link href="/settings?tab=security#sign-in-providers">
              {t("Set up Microsoft, Google or another provider")}
            </Link>
          ) : (
            t("The owner can set it up under Settings → Security.")
          )}
        </p>
      )}
      {available.length > 0 && (
        <div className="sso-link">
          {action && "link" in action ? (
            form(
              t("Continue to {provider}", { provider: available.find((p) => p.id === action.link)?.name ?? "" }),
              false,
            )
          ) : (
            <div className="row">
              {available.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="btn ghost sm"
                  onClick={() => {
                    close();
                    setAction({ link: p.id });
                  }}
                >
                  <Link2 size={15} aria-hidden />
                  {t("Link {provider}", { provider: p.name })}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
