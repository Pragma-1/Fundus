"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Palette, RotateCcw } from "lucide-react";
import { call } from "@/lib/client-api";
import { FONT_GROUPS, FONT_IDS, FONTS, type Appearance } from "@/lib/appearance";
import { MAIL_NOTE_LINES, MAIL_NOTE_MAX, type MailLook, mailTheme, parseMailLook, wikiPalette } from "@/lib/mail-look";
import { type MailContent, renderMail } from "@/lib/mail-template";
import { ColorWell, Segmented } from "./appearance-panel";
import { Field, useToast } from "./ui";
import { useDate, useLang, useT } from "./i18n";

/**
 * Settings → E-mail → Look of e-mails: like the wiki (Settings → Appearance) or a look of their
 * own, a mark before the name and a closing line. Saved a moment after each change; the preview
 * is the mail exactly as it is sent, in a sandboxed frame.
 */
export function MailLookPanel({
  initial,
  appearance,
  siteName,
}: {
  initial: MailLook;
  appearance: Appearance;
  siteName: string;
}) {
  const t = useT();
  const lang = useLang();
  const date = useDate();
  const toast = useToast();
  const [look, setLook] = useState(initial);
  const [note, setNote] = useState(initial.note);
  const [sample, setSample] = useState<"reset" | "test">("reset");
  const [variant, setVariant] = useState<"light" | "dark">(appearance.theme === "dark" ? "dark" : "light");
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  // the preview is built in the browser only (its address and the time are the browser's), and
  // starts in the theme the wiki is shown in right now
  const [origin, setOrigin] = useState<string | null>(null);
  useEffect(() => {
    setOrigin(window.location.origin);
    const th = document.documentElement.dataset.theme;
    setVariant((th ? th === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light");
  }, []);
  const latest = useRef(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** What gets sent: the look as edited, with the last valid closing line while the field shows an error. */
  const outgoing = useRef(initial);

  const noteLines = note.replace(/\r\n?/g, "\n").trim().split("\n").length;
  const noteProblem =
    note.trim().length > MAIL_NOTE_MAX
      ? t("At most {n} characters.", { n: MAIL_NOTE_MAX })
      : noteLines > MAIL_NOTE_LINES
        ? t("At most {n} lines.", { n: MAIL_NOTE_LINES })
        : null;

  const save = async () => {
    timer.current = null;
    setState("saving");
    const r = await call<MailLook>("/api/settings/mail-look", "PUT", outgoing.current);
    if (!r.ok) {
      setState("idle");
      toast.show({ ok: false, text: t(r.data.error ?? "Couldn’t save.") });
      return;
    }
    setState("saved");
  };
  // a pending save still goes out when leaving the page
  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
        void call("/api/settings/mail-look", "PUT", outgoing.current);
      }
    },
    [],
  );
  const change = (next: MailLook) => {
    latest.current = next;
    setLook(next);
    setState("idle");
    // a closing line that is too long is shown with its error, not sent; everything else still is
    const send = parseMailLook(next) ?? parseMailLook({ ...next, note: outgoing.current.note });
    if (!send) return;
    outgoing.current = send;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 450);
  };
  const edit = (patch: Partial<MailLook>) => change({ ...latest.current, ...patch });

  /** Start an own look from what the wiki looks like now (its light theme). */
  const fromWiki = () => {
    const p = wikiPalette(appearance, "light");
    edit({
      page: p.page,
      header: p.header,
      accent: p.button,
      font: appearance.font === "custom" ? "inter" : appearance.font,
    });
  };

  const theme = useMemo(() => mailTheme(appearance, look), [appearance, look]);
  const both = !!theme.light && !!theme.dark;
  const shown = both ? variant : theme.light ? "light" : "dark";
  const html = useMemo(() => {
    if (origin === null) return "";
    const site = siteName || "Fundus";
    const c: MailContent =
      sample === "reset"
        ? {
            lang,
            site,
            heading: t("Reset your password"),
            preheader: t("Open the link within 30 minutes to choose a new password."),
            paragraphs: [
              t("Hello {name},", { name: "alex" }),
              t("someone asked to reset the password for your {site} account.", { site }),
              t("Open this link within 30 minutes to choose a new password:"),
            ],
            button: { label: t("Choose a new password"), url: `${origin}/reset#token=…` },
            linkFallback: t("If the button doesn’t work, copy this link into your browser:"),
            footer: t("If you didn’t ask for this, ignore this e-mail — your password stays unchanged."),
          }
        : {
            lang,
            site,
            heading: t("Your e-mail settings work"),
            paragraphs: [
              t("Hello {name},", { name: "alex" }),
              t(
                "this is a test message from {site}. If you can read it, password reset links and notifications will arrive as well.",
                { site },
              ),
            ],
            facts: [
              [t("Sent at"), date(Math.floor(Date.now() / 1000), true)],
              [t("Wiki address"), origin],
            ],
            button: { label: t("Open {site}", { site }), url: origin },
            footer: t("You receive this e-mail because an administrator pressed “Send test e-mail” in the settings."),
          };
    try {
      return renderMail(c, theme, shown).html;
    } catch {
      return "";
    }
    // the date is read when the sample changes, not on every render
  }, [theme, sample, shown, siteName, lang, t, origin]);

  const custom = look.mode === "custom";
  return (
    <section className="panel mail-look">
      {toast.node}
      <div className="row between">
        <h2 className="section-title">
          <Palette size={18} aria-hidden /> {t("Look of e-mails")}
        </h2>
        <span className="hint" role="status" aria-live="polite">
          {state === "saving" ? t("Saving…") : state === "saved" ? t("Saved.") : ""}
        </span>
      </div>
      <p className="hint section-note">
        {t("Password reset links, notices about account changes and test e-mails look like this.")}
      </p>
      <Segmented
        label={t("Look of e-mails")}
        value={look.mode}
        options={[
          ["wiki", t("Like the wiki")],
          ["custom", t("Own look")],
        ]}
        onChange={(mode) => edit({ mode })}
      />
      {!custom ? (
        <p className="hint">
          {t(
            "Colours and font follow the wiki’s appearance, in the light and the dark theme. Background pictures and gradients stay in the wiki.",
          )}{" "}
          <Link href="/settings?tab=appearance">{t("Change the appearance")}</Link>
        </p>
      ) : (
        <>
          <div className="cols-2 mail-look-fields">
            <Field id="ml-font" label={t("Font")}>
              <select
                className="input"
                id="ml-font"
                value={look.font}
                onChange={(e) => edit({ font: e.target.value as MailLook["font"] })}
              >
                {FONT_GROUPS.map((g) => (
                  <optgroup key={g} label={t(g)}>
                    {FONT_IDS.filter((id) => FONTS[id].group === g).map((id) => (
                      <option key={id} value={id}>
                        {FONTS[id].name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </Field>
            <div className="field">
              <span className="ap-label">{t("Colours")}</span>
              <div className="ap-pair">
                {(
                  [
                    ["page", t("Background")],
                    ["header", t("Header")],
                    ["accent", t("Buttons and links")],
                  ] as const
                ).map(([k, name]) => (
                  <span key={k} className="ap-swatch">
                    <ColorWell label={name} value={look[k]} onChange={(v) => edit({ [k]: v.toLowerCase() })} />
                    <span>
                      {name}
                      <span className="mono hint ap-code">{look[k]}</span>
                    </span>
                  </span>
                ))}
              </div>
            </div>
          </div>
          <div className="row wrap">
            <button type="button" className="btn ghost sm" onClick={fromWiki}>
              <RotateCcw size={15} aria-hidden />
              {t("Take colours and font from the wiki")}
            </button>
            <span className="hint">{t("Text colours are chosen to stay readable on your colours.")}</span>
          </div>
        </>
      )}
      <label className="check">
        <input type="checkbox" checked={look.mark} onChange={(e) => edit({ mark: e.target.checked })} />{" "}
        {t("Show the first letter of the wiki’s name as a mark in the header")}
      </label>
      <Field
        id="ml-note"
        label={t("Closing line (optional)")}
        hint={t("Plain text at the end of every e-mail, e.g. who runs the wiki. Up to {n} lines.", {
          n: MAIL_NOTE_LINES,
        })}
        error={noteProblem ?? undefined}
      >
        <textarea
          className="input"
          id="ml-note"
          rows={3}
          value={note}
          maxLength={MAIL_NOTE_MAX + 20}
          aria-invalid={noteProblem ? true : undefined}
          aria-describedby={noteProblem ? "ml-note-err" : "ml-note-hint"}
          onChange={(e) => {
            setNote(e.target.value);
            edit({ note: e.target.value.replace(/\r\n?/g, "\n").trim() });
          }}
        />
      </Field>
      <div className="mail-preview-bar">
        <span className="ap-label">{t("Preview")}</span>
        <Segmented
          label={t("Preview")}
          value={sample}
          options={[
            ["reset", t("Password reset")],
            ["test", t("Test e-mail")],
          ]}
          onChange={setSample}
        />
        {both && (
          <Segmented
            label={t("Theme")}
            value={variant}
            options={[
              ["light", t("Light")],
              ["dark", t("Dark")],
            ]}
            onChange={setVariant}
          />
        )}
      </div>
      {/* The frame is only created once the mail is built: created empty and filled a moment later,
          Chrome (sandboxed frames run in a process of their own) could finish the empty load last
          and show a blank box until the next change. */}
      {html ? (
        <iframe className="mail-preview" title={t("Preview of the e-mail")} sandbox="" srcDoc={html} />
      ) : (
        <div className="mail-preview" aria-hidden />
      )}
      <p className="hint">
        {both
          ? t(
              "Mail programs that follow the reader’s dark mode show the dark version; the others show the light one.",
            ) + " "
          : ""}
        {t(
          "The font only shows where it is installed on the reader’s device; elsewhere a similar one is used. Nothing is loaded from the internet when a mail is opened.",
        )}
      </p>
    </section>
  );
}
