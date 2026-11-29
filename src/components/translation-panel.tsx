"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Languages } from "lucide-react";
import { call } from "@/lib/client-api";
import { Actions, Notice } from "./ui";
import { useLang, useT } from "./i18n";
import { ConfirmIdentity, useIdentity } from "./identity";

export type DeeplStatus = {
  keySet: boolean;
  keyKind: "free" | "pro" | null;
  maxAccess: number;
  sendLevel: number;
  usage: { used: number; limit: number } | null;
  error: string | null;
  versions: number;
  publicRead: boolean;
};

/** Settings → Translation: DeepL for drafts of language versions (the owner decides, with the password). */
export function TranslationPanel({ initial, isOwner }: { initial: DeeplStatus; isOwner: boolean }) {
  const t = useT();
  const lang = useLang();
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [maxAccess, setMaxAccess] = useState(initial.maxAccess);
  const [key, setKey] = useState("");
  const [removeKey, setRemoveKey] = useState(false);
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { ready } = useIdentity(password);
  const newKind = key.trim() ? (key.trim().endsWith(":fx") ? "free" : "pro") : removeKey ? null : s.keyKind;
  const changed = maxAccess !== s.maxAccess || !!key.trim() || removeKey;
  // the reader's language, not the browser's: the same text on the server and in the browser
  const nf = (n: number) => new Intl.NumberFormat(lang === "de" ? "de-DE" : "en-GB").format(n);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const body: Record<string, unknown> = { password };
    if (maxAccess !== s.maxAccess && newKind !== "free") body.max_access = maxAccess;
    if (key.trim()) body.key = key.trim();
    else if (removeKey) body.key = null;
    const r = await call<DeeplStatus>("/api/settings/translation", "PUT", body);
    setBusy(false);
    if (r.ok) {
      setS(r.data);
      setMaxAccess(r.data.maxAccess);
      setKey("");
      setRemoveKey(false);
      setPassword("");
      setMsg({ ok: true, text: t("Saved.") });
      router.refresh();
    } else setMsg({ ok: false, text: t(r.data.error ?? "Something went wrong.") });
  };

  return (
    <section className="panel">
      <h2 className="section-title">
        <Languages size={18} aria-hidden /> {t("Translation")}
      </h2>
      <p className="hint">
        {t(
          "Every page can have a version in each language of the wiki, written by editors: in the editor, under the languages above the title. Readers see the version in their language; without one, the page as it was written.",
        )}
      </p>
      <p className="hint">
        {t(
          "With a DeepL API key, editors can have DeepL draft a version, which they check before saving. Only that sends anything to DeepL: the page’s title and text, when an editor asks for a draft.",
        )}
      </p>
      {!isOwner && <Notice>{t("Only the owner can change what is sent to DeepL.")}</Notice>}
      {msg && <Notice kind={msg.ok ? "info" : "error"}>{msg.text}</Notice>}
      <form onSubmit={submit}>
        <div className="field" style={{ marginTop: "1rem" }}>
          <label htmlFor="deepl-key">{t("DeepL API key")}</label>
          <input
            id="deepl-key"
            className="input"
            type="password"
            autoComplete="off"
            value={key}
            disabled={!isOwner}
            placeholder={
              s.keySet
                ? t("Set ({kind}) — enter a new one to replace it", {
                    kind: s.keyKind === "free" ? "DeepL API Free" : "DeepL API Pro",
                  })
                : t("Not set")
            }
            onChange={(e) => {
              setKey(e.target.value);
              setRemoveKey(false);
            }}
          />
          <span className="hint">
            {t(
              "From your account at deepl.com (API keys). Without a key, versions are written by hand. The key is tried before it is saved, stored encrypted and never shown again.",
            )}
          </span>
          {isOwner && s.keySet && !key && (
            <label className="check">
              <input type="checkbox" checked={removeKey} onChange={(e) => setRemoveKey(e.target.checked)} />{" "}
              {t("Remove the key")}
            </label>
          )}
        </div>
        {newKind === "free" && (
          <Notice>
            {t(
              "This is a free key: DeepL may use the texts for a limited time to improve its models, and there is no data processing agreement. Only pages everyone who can read the wiki sees can be sent. For anything else, use a DeepL API Pro key.",
            )}
          </Notice>
        )}
        {newKind === "pro" && (
          <Notice>
            {t(
              "A Pro key: DeepL deletes the texts after translating them and doesn’t use them to improve its services. The privacy notice then says DeepL processes them on your behalf — conclude DeepL’s data processing agreement for that (see deepl.com/privacy).",
            )}
          </Notice>
        )}
        {newKind === "free" && !s.publicRead && (
          <Notice kind="error">
            {t(
              "Reading this wiki requires signing in, so these pages aren’t public either. Use a free key only if their texts may be used by DeepL that way.",
            )}
          </Notice>
        )}
        <div className="field">
          <label htmlFor="tr-level">{t("Pages that may be sent to DeepL")}</label>
          <select
            id="tr-level"
            className="input"
            value={newKind === "free" ? 0 : maxAccess}
            disabled={!isOwner || newKind === "free"}
            onChange={(e) => setMaxAccess(Number(e.target.value))}
          >
            <option value={0}>{t("Only pages everyone who can read the wiki sees")}</option>
            <option value={1}>{t("Also pages for administrators and the owner")}</option>
            <option value={2}>{t("Also pages only the owner sees")}</option>
          </select>
          <span className="hint">
            {t(
              "Editors write versions of more private pages by hand: DeepL isn’t offered there. Only the title and the words are sent: no accounts, no addresses of links or pictures, no code.",
            )}
          </span>
        </div>
        {isOwner && changed && (
          <>
            <ConfirmIdentity id="tr-pw" label={t("Your password")} value={password} onChange={setPassword} />
            <Actions>
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  setMaxAccess(s.maxAccess);
                  setKey("");
                  setRemoveKey(false);
                }}
              >
                {t("Discard")}
              </button>
              <button className="btn" disabled={busy || !ready}>
                {busy ? t("Checking…") : t("Save")}
              </button>
            </Actions>
          </>
        )}
      </form>
      <h3>{t("Status")}</h3>
      <ul className="tr-status">
        <li>{t("Language versions of pages: {n}", { n: nf(s.versions) })}</li>
        {s.usage && (
          <li>
            {t("DeepL: {used} of {limit} characters used this month", {
              used: nf(s.usage.used),
              limit: nf(s.usage.limit),
            })}
          </li>
        )}
      </ul>
      {s.error && <Notice kind="error">{t(s.error)}</Notice>}
    </section>
  );
}
