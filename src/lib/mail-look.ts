// The look of the wiki's e-mails: either taken from the wiki's appearance (colours, page colour,
// sidebar tint, accent and font, light and dark), or chosen separately. Pure functions only: the
// settings page uses them for the live preview, the server for every mail it sends.
//
// Mail programs know neither CSS variables nor color-mix(), so every colour is worked out here, as
// a plain hex value, the same way globals.css and appearance.ts mix them in the browser (oklab).
import {
  type Appearance,
  accentPair,
  contrast,
  DEFAULT_ACCENT,
  DEFAULT_ACCENT_LIGHT,
  FONT_IDS,
  FONTS,
  type FontId,
  HEX,
  hexToRgb,
  luminance,
  rgbToHex,
} from "./appearance";

/* -------------------------------------------------------------- the setting */

export type MailLook = {
  /** "wiki": like Settings → Appearance; "custom": the colours and font below */
  mode: "wiki" | "custom";
  font: FontId;
  /** around the message */
  page: string;
  /** the band with the wiki's name */
  header: string;
  /** buttons, links and the mark before the name */
  accent: string;
  /** the mark (first letter of the wiki's name) before the name in the header */
  mark: boolean;
  /** an extra line at the end of every mail, e.g. who runs the wiki (plain text) */
  note: string;
};

export const MAIL_NOTE_MAX = 300;
export const MAIL_NOTE_LINES = 4;

export const DEFAULT_MAIL_LOOK: MailLook = {
  mode: "wiki",
  font: "inter",
  page: "#f5f5f5",
  header: "#f1f1f1",
  accent: "#171717",
  mark: true,
  note: "",
};

/** Checks a mail look from a browser or the database: everything of the right kind, or null. */
export function parseMailLook(raw: unknown): MailLook | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const hex = (v: unknown) => (typeof v === "string" && HEX.test(v.toLowerCase()) ? v.toLowerCase() : null);
  const mode = o.mode === "wiki" || o.mode === "custom" ? o.mode : null;
  const font = typeof o.font === "string" && (FONT_IDS as string[]).includes(o.font) ? (o.font as FontId) : null;
  const page = hex(o.page);
  const header = hex(o.header);
  const accent = hex(o.accent);
  const mark = typeof o.mark === "boolean" ? o.mark : null;
  const note = typeof o.note === "string" ? o.note.replace(/\r\n?/g, "\n").trim() : null;
  if (!mode || !font || !page || !header || !accent || mark === null || note === null) return null;
  // plain text: no control characters but line breaks, no text-direction overrides, a few lines at most
  if (
    note.length > MAIL_NOTE_MAX ||
    /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(note)
  )
    return null;
  if (note.split("\n").length > MAIL_NOTE_LINES) return null;
  return { mode, font, page, header, accent, mark, note };
}

const MAIL_LOOK_VERSION = 1;
export const storedMailLook = (l: MailLook) => JSON.stringify({ v: MAIL_LOOK_VERSION, ...l });

/** The stored value, or the default when it's missing or not valid. */
export function mailLookFrom(stored: string): MailLook {
  try {
    return parseMailLook(JSON.parse(stored)) ?? DEFAULT_MAIL_LOOK;
  } catch {
    return DEFAULT_MAIL_LOOK;
  }
}

/* ------------------------------------------------------------------ colours */

type Lab = [number, number, number];
const toLinear = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (x: number) => {
  const c = Math.min(1, Math.max(0, x)); // a mix can land a hair outside sRGB
  return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
};
function toOklab(hex: string): Lab {
  const [r, g, b] = hexToRgb(hex).map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function fromOklab([L, a, b]: Lab): string {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return rgbToHex(
    [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ].map(fromLinear),
  );
}

/** color-mix(in oklab, a p%, b) as a hex colour. */
export function mix(a: string, p: number, b: string): string {
  const x = toOklab(a);
  const y = toOklab(b);
  const t = p / 100;
  return fromOklab([0, 1, 2].map((i) => x[i] * t + y[i] * (1 - t)) as Lab);
}

const lum = (hex: string) => luminance(hexToRgb(hex));
export const contrastOf = (a: string, b: string) => contrast(lum(a), lum(b));
/** Black or white, whichever reads better on the colour (at least 4.58:1 on any colour). */
const inkOn = (hex: string) => (contrastOf("#000000", hex) >= contrastOf("#ffffff", hex) ? "#000000" : "#ffffff");

/** The colour, moved towards the text colour until it reads as link text on the background (4.5:1). */
function readable(color: string, bg: string, ink: string): string {
  let c = color;
  for (let k = 1; k <= 10 && contrastOf(c, bg) < 4.5; k++) c = mix(color, 100 - k * 10, ink);
  return contrastOf(c, bg) >= 4.5 ? c : ink;
}

/* ----------------------------------------------------------------- palettes */

export type MailPalette = {
  page: string;
  sheet: string;
  panel: string;
  line: string;
  ink: string;
  ink2: string;
  header: string;
  headerInk: string;
  mark: string;
  markInk: string;
  button: string;
  buttonInk: string;
  link: string;
};

/** The hand-tuned values of globals.css, per theme. */
const TOKENS = {
  light: { page: "#f5f5f5", sheet: "#fbfbfb", panel: "#f1f1f1", line: "#e0e0e0", ink: "#0a0a0a", ink2: "#646464" },
  dark: { page: "#111111", sheet: "#1c1c1c", panel: "#171717", line: "#272727", ink: "#ececec", ink2: "#9e9e9e" },
} as const;
/** The neutral accent of globals.css (black on light surfaces, white on dark ones). */
const NEUTRAL = {
  light: { accent: DEFAULT_ACCENT_LIGHT, ink: "#fafafa" },
  dark: { accent: DEFAULT_ACCENT, ink: "#171717" },
} as const;

/** Page colour → surfaces, as lightSurfaces / darkSurfaces in appearance.ts do it. */
function surfaces(page: string, dark: boolean) {
  return dark
    ? { page, sheet: mix(page, 91, "#ffffff"), panel: mix(page, 96, "#ffffff"), line: mix(page, 86, "#ffffff") }
    : { page, sheet: mix(page, 40, "#ffffff"), panel: mix(page, 97, "#000000"), line: mix(page, 89, "#000000") };
}

/** One theme of the wiki's look: what a reader sees in Fundus, as far as a mail can show it. */
export function wikiPalette(a: Appearance, theme: "light" | "dark"): MailPalette {
  const dark = theme === "dark";
  const tok = TOKENS[theme];
  const own = a.background.base === "color" ? (dark ? a.background.colorDark : a.background.colorLight) : "";
  const s = own ? surfaces(own, dark) : tok;
  const ac = accentPair(a.accent, a.accentLight);
  const neutral = ac.dark === DEFAULT_ACCENT && ac.light === DEFAULT_ACCENT_LIGHT;
  const accent = neutral ? NEUTRAL[theme].accent : dark ? ac.dark : ac.light;
  const accentInk = neutral ? NEUTRAL[theme].ink : dark ? ac.darkFg : ac.lightFg;
  const tint = dark ? a.tint.dark : a.tint.light;
  // the header is the sidebar: the panel colour, with a little of the tint
  const header = tint ? mix(tint, dark ? 14 : 10, s.panel) : s.panel;
  return {
    page: s.page,
    sheet: s.sheet,
    panel: s.panel,
    line: s.line,
    ink: tok.ink,
    ink2: tok.ink2,
    header,
    headerInk: tok.ink,
    mark: accent,
    markInk: accentInk,
    button: accent,
    buttonInk: accentInk,
    link: readable(accent, s.sheet, tok.ink),
  };
}

/**
 * Surfaces for a page colour chosen for the mails: like the wiki's, but the message's own surface
 * is moved towards white (or near-black) until both text colours read well on it, so any page
 * colour gives a readable mail.
 */
function mailSurfaces(page: string, dark: boolean) {
  const tok = TOKENS[dark ? "dark" : "light"];
  const toward = dark ? TOKENS.dark.page : "#ffffff";
  let sheet = surfaces(page, dark).sheet;
  for (let k = 0; k < 12 && (contrastOf(tok.ink, sheet) < 7 || contrastOf(tok.ink2, sheet) < 4.5); k++)
    sheet = mix(sheet, 75, toward);
  return {
    page,
    sheet,
    panel: dark ? mix(sheet, 95, "#ffffff") : mix(sheet, 96, "#000000"),
    line: dark ? mix(sheet, 86, "#ffffff") : mix(sheet, 89, "#000000"),
  };
}

/** The colours chosen for the mails, with light or dark text, whichever suits the page colour. */
export function customPalette(l: Pick<MailLook, "page" | "header" | "accent">): MailPalette {
  const dark =
    contrastOf(TOKENS.dark.ink, surfaces(l.page, true).sheet) >
    contrastOf(TOKENS.light.ink, surfaces(l.page, false).sheet);
  const tok = TOKENS[dark ? "dark" : "light"];
  const s = mailSurfaces(l.page, dark);
  return {
    ...s,
    ink: tok.ink,
    ink2: tok.ink2,
    header: l.header,
    headerInk: inkOn(l.header),
    mark: l.accent,
    markInk: inkOn(l.accent),
    button: l.accent,
    buttonInk: inkOn(l.accent),
    link: readable(l.accent, s.sheet, tok.ink),
  };
}

/** Is this palette a dark one (light text)? */
export const isDark = (p: MailPalette) => lum(p.ink) > lum(p.sheet);

/* -------------------------------------------------------------------- fonts */

const SANS = "'Segoe UI',system-ui,-apple-system,Roboto,Helvetica,Arial,sans-serif";
const SERIF = "Georgia,'Times New Roman',Times,serif";
const MONO = "Consolas,'Courier New',Courier,monospace";
const NARROW = "'Arial Narrow','Helvetica Neue',Arial,sans-serif";
const HAND = "'Segoe Print','Bradley Hand',cursive";
const FALLBACK: Record<(typeof FONTS)[FontId]["group"], string> = {
  Clean: SANS,
  Friendly: SANS,
  Serif: SERIF,
  Futuristic: SANS,
  "Condensed and bold": NARROW,
  Retro: MONO,
  Handwritten: HAND,
  Monospace: MONO,
  Device: SANS,
};

/**
 * A font for mails: its name (shown where the reader has it installed), then the closest font
 * every mail program has. Web fonts are never loaded: fetching one from the wiki or a font host
 * would report every opened mail to that server. Single quotes only (it goes into style="…").
 */
export function mailFontStack(font: FontId | "custom", custom = ""): string {
  if (font === "custom") {
    const name = custom.replace(/[^\w \-]/g, "").trim();
    return `${name ? `'${name}',` : ""}'Inter Variable',Inter,${SANS}`;
  }
  const own = FONTS[font].stack
    .split(",")
    .map((x) => x.trim().replace(/"/g, "'"))
    .filter(Boolean);
  return [...own, FALLBACK[FONTS[font].group]].join(",");
}

/* -------------------------------------------------------------------- theme */

export type MailTheme = {
  font: string;
  /** a light and/or a dark palette: with both, mail programs that can switch follow the reader's setting */
  light: MailPalette | null;
  dark: MailPalette | null;
  mark: boolean;
  note: string;
};

/** What every mail looks like, from the wiki's appearance and the mail settings. */
export function mailTheme(a: Appearance, look: MailLook): MailTheme {
  const common = { mark: look.mark, note: look.note };
  if (look.mode === "custom") {
    const p = customPalette(look);
    return { ...common, font: mailFontStack(look.font), light: isDark(p) ? null : p, dark: isDark(p) ? p : null };
  }
  return {
    ...common,
    font: mailFontStack(a.font, a.customFont),
    light: a.theme === "dark" ? null : wikiPalette(a, "light"),
    dark: a.theme === "light" ? null : wikiPalette(a, "dark"),
  };
}
