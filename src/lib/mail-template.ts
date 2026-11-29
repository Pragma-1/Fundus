import { isDark, type MailPalette, type MailTheme } from "./mail-look";

/*
 * HTML e-mails in the look chosen under Settings → E-mail: the wiki's own (colours, font, light and
 * dark) or one of their own (mail-look.ts). Tables and inline styles, because that is what mail
 * programs render reliably; a dark variant, where the look has one, comes as a prefers-color-scheme
 * block for the programs that follow the reader's setting (the others show the inline colours).
 * Nothing is ever loaded from anywhere: no pictures, no web fonts, no stylesheets. Every dynamic
 * value is HTML-escaped; colours are checked hex values; links must be http(s).
 */

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export type MailContent = {
  /** Language the mail is written in (for the html lang attribute: screen readers, hyphenation). */
  lang: "de" | "en";
  site: string;
  /** Inbox preview line (hidden in the body). */
  preheader?: string;
  heading: string;
  paragraphs: string[];
  button?: { label: string; url: string };
  /** Shown under the button: the raw link, for clients that block buttons. */
  linkFallback?: string;
  /** Key/value lines in a light box, e.g. time and address of a change. */
  facts?: [string, string][];
  footer: string;
};

const safeHref = (u: string) => (/^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : "#");
const HEX = /^#[0-9a-f]{6}$/;

/** The mark before the wiki's name: its first letter, as in an avatar. */
const initial = (site: string) => Array.from(site.trim())[0]?.toLocaleUpperCase() ?? "";

/** The dark variant as rules for mail programs that follow the reader's setting. */
function darkRules(p: MailPalette): string {
  const r = (sel: string, decl: string) => `${sel}{${decl}}`;
  return (
    "@media (prefers-color-scheme: dark){" +
    r(".m-page", `background:${p.page}!important`) +
    r(".m-sheet", `background:${p.sheet}!important;border-color:${p.line}!important`) +
    r(".m-head", `background:${p.header}!important;border-color:${p.line}!important`) +
    r(".m-head-ink", `color:${p.headerInk}!important`) +
    r(".m-mark", `background:${p.mark}!important;color:${p.markInk}!important`) +
    r(".m-ink", `color:${p.ink}!important`) +
    r(".m-ink2", `color:${p.ink2}!important`) +
    r(".m-panel", `background:${p.panel}!important`) +
    r(".m-line", `border-color:${p.line}!important`) +
    r(".m-btn", `background:${p.button}!important`) +
    r(".m-btn-a", `color:${p.buttonInk}!important`) +
    r(".m-link", `color:${p.link}!important`) +
    "}"
  );
}

/**
 * The mail as HTML and as plain text. `only` shows just one variant of a look that has both (the
 * preview in the settings, where the reader's setting isn't the point).
 */
export function renderMail(c: MailContent, theme: MailTheme, only?: "light" | "dark"): { html: string; text: string } {
  const light = only === "dark" && theme.dark ? null : theme.light;
  const dark = only === "light" && theme.light ? null : theme.dark;
  const C = (light ?? dark)!; // the inline colours: light where there is a light variant
  const alt = light && dark ? dark : null;
  // every colour that goes into the HTML is a plain hex value (checked: nothing else can reach a style)
  for (const p of [C, alt])
    if (p && !Object.values(p).every((v) => HEX.test(v))) throw new Error("mail colours must be hex values");
  const F = theme.font.replace(/["<>&]/g, "");
  const scheme = alt ? "light dark" : isDark(C) ? "dark" : "light";

  const p = (s: string) =>
    `<p class="m-ink" style="margin:0 0 14px;font-family:${F};font-size:15px;line-height:1.6;color:${C.ink};">${esc(s)}</p>`;
  const facts = c.facts?.length
    ? `<table role="presentation" class="m-panel" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 18px;background:${C.panel};border-radius:8px;">` +
      c.facts
        .map(
          ([k, v]) =>
            `<tr><td class="m-ink2" style="padding:8px 14px;font-family:${F};font-size:13.5px;color:${C.ink2};white-space:nowrap;vertical-align:top;">${esc(k)}</td><td class="m-ink" style="padding:8px 14px 8px 0;font-family:${F};font-size:13.5px;color:${C.ink};word-break:break-word;">${esc(v)}</td></tr>`,
        )
        .join("") +
      `</table>`
    : "";
  // A button whose link isn't plain http(s) is dropped altogether (never rendered as a link or as text).
  const btn = c.button && safeHref(c.button.url) !== "#" ? c.button : undefined;
  const button = btn
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 18px;"><tr><td class="m-btn" style="border-radius:8px;background:${C.button};">` +
      `<a class="m-btn-a" href="${esc(btn.url)}" target="_blank" rel="noopener" style="display:inline-block;padding:12px 22px;font-family:${F};font-size:15px;font-weight:600;color:${C.buttonInk};text-decoration:none;border-radius:8px;">${esc(btn.label)}</a>` +
      `</td></tr></table>` +
      (c.linkFallback
        ? `<p class="m-ink2" style="margin:0 0 14px;font-family:${F};font-size:12.5px;line-height:1.5;color:${C.ink2};">${esc(c.linkFallback)}<br><a class="m-link" href="${esc(btn.url)}" style="color:${C.link};word-break:break-all;">${esc(btn.url)}</a></p>`
        : "")
    : "";
  const letter = initial(c.site);
  const mark =
    theme.mark && letter
      ? `<td class="m-mark" width="28" height="28" align="center" valign="middle" style="width:28px;height:28px;background:${C.mark};border-radius:7px;font-family:${F};font-size:14px;line-height:28px;font-weight:700;color:${C.markInk};text-align:center;">${esc(letter)}</td><td width="10" style="width:10px;font-size:0;line-height:0;">&nbsp;</td>`
      : "";
  const note = theme.note
    ? `<br><br>${theme.note
        .split("\n")
        .map((l) => esc(l))
        .join("<br>")}`
    : "";
  const html = `<!doctype html>
<html lang="${c.lang === "en" ? "en" : "de"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="${scheme}"><meta name="supported-color-schemes" content="${scheme}"><title>${esc(c.heading)}</title>${alt ? `<style>${darkRules(alt)}</style>` : ""}</head>
<body class="m-page" style="margin:0;padding:0;background:${C.page};">
${c.preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(c.preheader)}</div>` : ""}
<table role="presentation" class="m-page" width="100%" cellpadding="0" cellspacing="0" style="background:${C.page};"><tr><td align="center" style="padding:28px 12px;">
<table role="presentation" class="m-sheet" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:${C.sheet};border:1px solid ${C.line};border-radius:12px;overflow:hidden;">
<tr><td class="m-head" style="background:${C.header};padding:14px 26px;border-bottom:1px solid ${C.line};"><table role="presentation" cellpadding="0" cellspacing="0"><tr>${mark}<td class="m-head-ink" style="font-family:${F};font-size:16px;font-weight:600;letter-spacing:-.01em;color:${C.headerInk};">${esc(c.site)}</td></tr></table></td></tr>
<tr><td style="padding:28px 26px 12px;">
<h1 class="m-ink" style="margin:0 0 16px;font-family:${F};font-size:21px;line-height:1.3;font-weight:700;letter-spacing:-.01em;color:${C.ink};">${esc(c.heading)}</h1>
${c.paragraphs.map(p).join("\n")}
${facts}${button}
</td></tr>
<tr><td class="m-ink2 m-line" style="padding:14px 26px 18px;border-top:1px solid ${C.line};font-family:${F};font-size:12.5px;line-height:1.5;color:${C.ink2};">${esc(c.footer)}${note}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    c.heading,
    "",
    ...c.paragraphs.flatMap((x) => [x, ""]),
    ...(c.facts ?? []).map(([k, v]) => `${k}: ${v}`),
    ...(c.facts?.length ? [""] : []),
    ...(btn ? [`${btn.label}:`, btn.url, ""] : []),
    "—",
    c.footer,
    ...(theme.note ? ["", theme.note] : []),
  ].join("\n");
  return { html, text };
}
