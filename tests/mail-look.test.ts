import { describe, expect, it } from "vitest";
import { applyPreset, type Appearance, DEFAULT_APPEARANCE, FONT_IDS, THEME_PRESETS } from "@/lib/appearance";
import {
  contrastOf,
  customPalette,
  DEFAULT_MAIL_LOOK,
  type MailLook,
  mailFontStack,
  mailLookFrom,
  mailTheme,
  mix,
  parseMailLook,
  storedMailLook,
  wikiPalette,
} from "@/lib/mail-look";
import { type MailContent, renderMail } from "@/lib/mail-template";

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const preset = (id: string): Appearance =>
  applyPreset(
    DEFAULT_APPEARANCE,
    THEME_PRESETS.find((p) => p.id === id)!,
  );
const content: MailContent = {
  lang: "en",
  site: "Fundus",
  heading: "Reset your password",
  preheader: "Open the link",
  paragraphs: ["Hello", "someone asked"],
  facts: [["When", "now"]],
  button: { label: "Choose a new password", url: "https://wiki.example/reset#token=abc" },
  linkFallback: "If the button doesn’t work:",
  footer: "If you didn’t ask for this, ignore this e-mail.",
};

describe("the look of e-mails: the setting", () => {
  it("is checked as a whole; anything odd is refused", () => {
    expect(parseMailLook(DEFAULT_MAIL_LOOK)).toEqual(DEFAULT_MAIL_LOOK);
    expect(parseMailLook({ ...DEFAULT_MAIL_LOOK, page: "#ABCDEF" })?.page).toBe("#abcdef");
    expect(parseMailLook({ ...DEFAULT_MAIL_LOOK, note: "  a\r\nb  " })?.note).toBe("a\nb");
    for (const bad of [
      null,
      "x",
      [],
      { ...DEFAULT_MAIL_LOOK, mode: "fancy" },
      { ...DEFAULT_MAIL_LOOK, font: "comic-sans" },
      { ...DEFAULT_MAIL_LOOK, font: "custom" },
      { ...DEFAULT_MAIL_LOOK, page: "red" },
      { ...DEFAULT_MAIL_LOOK, header: "#12345" },
      { ...DEFAULT_MAIL_LOOK, accent: "#1234567" },
      { ...DEFAULT_MAIL_LOOK, accent: "#123456;background:url(x)" },
      { ...DEFAULT_MAIL_LOOK, mark: "yes" },
      { ...DEFAULT_MAIL_LOOK, note: 5 },
      { ...DEFAULT_MAIL_LOOK, note: "x".repeat(301) },
      { ...DEFAULT_MAIL_LOOK, note: "a\nb\nc\nd\ne" },
      { ...DEFAULT_MAIL_LOOK, note: "tab\there" },
      { ...DEFAULT_MAIL_LOOK, note: "line separator" },
      { ...DEFAULT_MAIL_LOOK, note: "nul\u0000" },
      { ...DEFAULT_MAIL_LOOK, note: "evil\u202egnp.exe" },
      (({ note: _n, ...rest }) => rest)(DEFAULT_MAIL_LOOK),
    ])
      expect(parseMailLook(bad), JSON.stringify(bad)).toBeNull();
  });

  it("round-trips through storage; a missing or broken value is the default (like the wiki)", () => {
    const l: MailLook = { ...DEFAULT_MAIL_LOOK, mode: "custom", font: "serif", note: "Hi" };
    expect(JSON.parse(storedMailLook(l)).v).toBe(1);
    expect(mailLookFrom(storedMailLook(l))).toEqual(l);
    expect(mailLookFrom("")).toEqual(DEFAULT_MAIL_LOOK);
    expect(mailLookFrom("{x")).toEqual(DEFAULT_MAIL_LOOK);
    expect(mailLookFrom(JSON.stringify({ ...l, page: "x" }))).toEqual(DEFAULT_MAIL_LOOK);
    expect(DEFAULT_MAIL_LOOK.mode).toBe("wiki");
  });
});

describe("the look of e-mails: like the wiki", () => {
  it("the neutral default uses the values of globals.css, light and dark", () => {
    const l = wikiPalette(DEFAULT_APPEARANCE, "light");
    expect(l).toMatchObject({ page: "#f5f5f5", sheet: "#fbfbfb", panel: "#f1f1f1", line: "#e0e0e0" });
    expect(l).toMatchObject({ ink: "#0a0a0a", header: "#f1f1f1", button: "#171717", buttonInk: "#fafafa" });
    const d = wikiPalette(DEFAULT_APPEARANCE, "dark");
    expect(d).toMatchObject({
      page: "#111111",
      sheet: "#1c1c1c",
      ink: "#ececec",
      button: "#fafafa",
      buttonInk: "#171717",
    });
  });

  it("a preset's page colour, sidebar tint and accent are mixed as in the browser (oklab)", () => {
    const a = preset("deepsea");
    const l = wikiPalette(a, "light");
    expect(l.page).toBe("#e6f0f6");
    expect(l.sheet).toBe(mix("#e6f0f6", 40, "#ffffff"));
    expect(l.button).toBe("#0e7c74");
    expect(l.header).toBe(mix(a.tint.light, 10, l.panel));
    expect(wikiPalette(a, "dark").button).toBe("#4fd1c5");
    // values computed in Chromium with color-mix(in oklab, …)
    expect(mix("#e6f0f6", 40, "#ffffff")).toBe("#f5f9fb");
    expect(mix("#e6f0f6", 97, "#000000")).toBe("#dde7ec");
    expect(mix("#04121f", 91, "#ffffff")).toBe("#152330");
    expect(mix("#ff0000", 50, "#0000ff")).toBe("#8c53a2");
  });

  it("follows the wiki's default theme: system → light plus dark, light → light, dark → dark", () => {
    const sys = mailTheme(DEFAULT_APPEARANCE, DEFAULT_MAIL_LOOK);
    expect(sys.light && sys.dark).toBeTruthy();
    const sysHtml = renderMail(content, sys).html;
    expect(sysHtml).toContain('<meta name="color-scheme" content="light dark">');
    expect(sysHtml).toContain("@media (prefers-color-scheme: dark)");
    expect(sysHtml).toContain("background:#f5f5f5;"); // inline: light
    const light = renderMail(content, mailTheme({ ...DEFAULT_APPEARANCE, theme: "light" }, DEFAULT_MAIL_LOOK)).html;
    expect(light).toContain('content="light"');
    expect(light).not.toContain("<style>");
    const dark = renderMail(content, mailTheme({ ...DEFAULT_APPEARANCE, theme: "dark" }, DEFAULT_MAIL_LOOK)).html;
    expect(dark).toContain('content="dark"');
    expect(dark).toContain("background:#111111;");
    expect(dark).not.toContain("<style>");
    // the preview can show either variant on its own
    const onlyDark = renderMail(content, sys, "dark").html;
    expect(onlyDark).toContain("background:#111111;");
    expect(onlyDark).not.toContain("<style>");
    expect(renderMail(content, sys, "light").html).toBe(light);
  });

  it("uses the wiki's font by name, then the closest font every mail program has", () => {
    expect(mailFontStack("inter")).toBe(
      "'Inter Variable',Inter,'Segoe UI',system-ui,-apple-system,Roboto,Helvetica,Arial,sans-serif",
    );
    expect(mailFontStack("fraunces")).toMatch(/^'Fraunces Variable',Fraunces,Georgia,Georgia,'Times New Roman'/);
    expect(mailFontStack("mono")).toMatch(/monospace$/);
    expect(mailFontStack("caveat")).toMatch(/cursive$/);
    expect(mailFontStack("oswald")).toContain("'Arial Narrow'");
    expect(mailFontStack("custom", "My Font")).toMatch(/^'My Font','Inter Variable',Inter,/);
    expect(mailFontStack("custom", "")).toMatch(/^'Inter Variable',Inter,/);
    for (const f of FONT_IDS) expect(mailFontStack(f)).not.toMatch(/["<>&;]/);
    const html = renderMail(content, mailTheme({ ...DEFAULT_APPEARANCE, font: "playfair" }, DEFAULT_MAIL_LOOK)).html;
    expect(html).toContain("font-family:'Playfair Display Variable','Playfair Display',Georgia,");
  });

  it("every preset gives readable mails: text, buttons and links", () => {
    for (const p of THEME_PRESETS)
      for (const theme of ["light", "dark"] as const) {
        const c = wikiPalette(preset(p.id), theme);
        const where = `${p.id}/${theme}`;
        expect(contrastOf(c.ink, c.sheet), where).toBeGreaterThanOrEqual(7);
        expect(contrastOf(c.ink2, c.sheet), where).toBeGreaterThanOrEqual(3);
        expect(contrastOf(c.ink2, c.panel), where).toBeGreaterThanOrEqual(3);
        expect(contrastOf(c.headerInk, c.header), where).toBeGreaterThanOrEqual(4.5);
        expect(contrastOf(c.buttonInk, c.button), where).toBeGreaterThanOrEqual(3);
        expect(contrastOf(c.link, c.sheet), where).toBeGreaterThanOrEqual(4.5);
      }
  });
});

describe("the look of e-mails: one of their own", () => {
  it("uses the chosen colours and font, and picks readable text for them", () => {
    const look: MailLook = {
      ...DEFAULT_MAIL_LOOK,
      mode: "custom",
      font: "serif",
      page: "#fff7e6",
      header: "#7a2e0e",
      accent: "#ffd319",
    };
    const t = mailTheme(preset("dracula"), look); // the wiki's look doesn't matter now
    expect(t.dark).toBeNull();
    const c = t.light!;
    expect(c.page).toBe("#fff7e6");
    expect(c.header).toBe("#7a2e0e");
    expect(c.headerInk).toBe("#ffffff");
    expect(c.button).toBe("#ffd319");
    expect(c.buttonInk).toBe("#000000");
    expect(contrastOf(c.link, c.sheet)).toBeGreaterThanOrEqual(4.5); // yellow links are darkened
    expect(t.font).toMatch(/^'Source Serif 4 Variable'/);
    // a dark page: light text, a dark mail
    const night = mailTheme(DEFAULT_APPEARANCE, { ...look, page: "#0b1020", header: "#0b1020", accent: "#8ab4ff" });
    expect(night.light).toBeNull();
    expect(night.dark!.ink).toBe("#ececec");
    expect(renderMail(content, night).html).toContain('content="dark"');
  });

  it("random colours never give unreadable text", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 0xffffff;
    const hex = () => "#" + Math.floor(rnd()).toString(16).padStart(6, "0");
    for (let i = 0; i < 2000; i++) {
      const c = customPalette({ page: hex(), header: hex(), accent: hex() });
      expect(contrastOf(c.ink, c.sheet)).toBeGreaterThanOrEqual(7);
      expect(contrastOf(c.ink, c.panel)).toBeGreaterThanOrEqual(4.5);
      expect(contrastOf(c.ink2, c.sheet)).toBeGreaterThanOrEqual(4.5);
      expect(contrastOf(c.ink2, c.panel)).toBeGreaterThanOrEqual(3);
      expect(contrastOf(c.headerInk, c.header)).toBeGreaterThanOrEqual(4.5);
      expect(contrastOf(c.buttonInk, c.button)).toBeGreaterThanOrEqual(4.5);
      expect(contrastOf(c.markInk, c.mark)).toBeGreaterThanOrEqual(4.5);
      expect(contrastOf(c.link, c.sheet)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("the mail itself", () => {
  const all = [
    mailTheme(DEFAULT_APPEARANCE, DEFAULT_MAIL_LOOK),
    ...THEME_PRESETS.map((p) => mailTheme(preset(p.id), DEFAULT_MAIL_LOOK)),
    mailTheme(DEFAULT_APPEARANCE, {
      ...DEFAULT_MAIL_LOOK,
      mode: "custom",
      page: "#000000",
      header: "#ffffff",
      accent: "#00ff00",
    }),
  ];

  it("loads nothing from anywhere and holds only plain colours", () => {
    for (const t of all) {
      const { html } = renderMail(content, t);
      expect(html).not.toMatch(/<img|<link|<script|@import|@font-face|url\(|color-mix|var\(--/i);
      // the only address in the mail is the button's (and its fallback)
      expect([...html.matchAll(/https?:\/\/[^\s"'<]+/g)].map((m) => m[0])).toEqual([
        "https://wiki.example/reset#token=abc",
        "https://wiki.example/reset#token=abc",
        "https://wiki.example/reset#token=abc",
      ]);
      for (const m of html.matchAll(/(?:background|color|border-color):([^;"}!]+)/g))
        expect(m[1].trim(), m[0]).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("the mark, the closing line and the escaping", () => {
    const t = mailTheme(DEFAULT_APPEARANCE, { ...DEFAULT_MAIL_LOOK, note: "<b>Verein</b> & Co\nZeile 2" });
    const { html, text } = renderMail({ ...content, site: "ärzte-Wiki" }, t);
    expect(html).toContain('class="m-mark"');
    expect(html).toContain(">Ä</td>");
    expect(html).toContain("&lt;b&gt;Verein&lt;/b&gt; &amp; Co<br>Zeile 2");
    expect(text.endsWith("<b>Verein</b> & Co\nZeile 2")).toBe(true);
    const plain = renderMail(content, mailTheme(DEFAULT_APPEARANCE, { ...DEFAULT_MAIL_LOOK, mark: false })).html;
    expect(plain).not.toContain('class="m-mark"');
    expect(renderMail({ ...content, site: "<x>" }, all[0]).html).toContain(">&lt;</td>");
  });

  it("refuses colours that aren't plain hex values, even if one got past the checks", () => {
    const t = mailTheme(DEFAULT_APPEARANCE, DEFAULT_MAIL_LOOK);
    const bad = clone(t);
    bad.light!.button = "red;background:url(https://evil.example/x)";
    expect(() => renderMail(content, bad)).toThrow(/hex/);
  });
});
