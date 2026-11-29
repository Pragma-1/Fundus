import "./setup-env";
import { describe, expect, it } from "vitest";
import { updateSettings, getSettings } from "@/lib/settings";
import { enabledLegalKeys, generateLegal, getLegal, isLegalEnabled, missingOperatorFields } from "@/lib/legal";
import { renderMarkdown } from "@/lib/markdown";
import { setSsoSecret } from "@/lib/sso";

/** Section numbers ("## 3. …") must stay 1, 2, 3 … whatever sections are switched on. */
const numbers = (md: string) => [...md.matchAll(/^## (\d+)\./gm)].map((m) => Number(m[1]));
const consecutive = (ns: number[]) => ns.every((n, i) => n === i + 1);

describe("legal pages", () => {
  it("publishes all three pages by default and asks for name, address and e-mail", async () => {
    const cfg = await getSettings();
    expect(enabledLegalKeys(cfg)).toEqual(["privacy", "terms", "imprint"]);
    expect(await missingOperatorFields()).toEqual(["operator_name", "operator_address", "operator_email"]);
    const privacy = await generateLegal("privacy", "de");
    expect(privacy).not.toContain("Cloudflare");
    expect(privacy).toContain("beim bloßen Lesen werden keine Daten an Dritte übertragen");
    expect(privacy).toContain("[Bitte in den Einstellungen ergänzen]");
    expect(await generateLegal("terms", "de")).toContain("[Impressum](/imprint)");
    expect(consecutive(numbers(privacy))).toBe(true);
  });

  it("is neutral by default and describes Cloudflare only when the operator switches it on — in both languages", async () => {
    expect((await getSettings()).legal_cloudflare).toBe(false);
    for (const lang of ["de", "en"] as const) {
      const neutral = await generateLegal("privacy", lang);
      expect(neutral).not.toContain("Cloudflare");
      expect(neutral).not.toContain("__cf_bm");
    }
    await updateSettings({ legal_cloudflare: true });
    for (const lang of ["de", "en"] as const) {
      const md = await generateLegal("privacy", lang);
      expect(md).toMatch(
        lang === "de" ? /## \d+\. Bereitstellung über Cloudflare/ : /## \d+\. Delivery via Cloudflare/,
      );
      // what is processed, that TLS ends at Cloudflare, the transfer basis and the cookies
      expect(md).toMatch(
        lang === "de" ? /HTTPS-Verbindung Ihres Browsers endet bei Cloudflare/ : /HTTPS connection ends at Cloudflare/,
      );
      expect(md).toContain("Data Privacy Framework");
      expect(md).toMatch(lang === "de" ? /Standardvertragsklauseln/ : /standard contractual clauses/);
      expect(md).toContain("https://www.cloudflare.com/privacypolicy/");
      for (const c of ["__cf_bm", "cf_clearance", "_cfuvid"]) expect(md).toContain(c);
      expect(md).toMatch(
        lang === "de"
          ? /Cloudflare als Netzwerk- und Sicherheitsdienstleister/
          : /Cloudflare as network and security provider/,
      );
      expect(consecutive(numbers(md))).toBe(true);
    }
    // the "nothing goes to third parties" promise is no longer made without qualification
    const de = await generateLegal("privacy", "de");
    expect(de).not.toContain("ausgeliefert – beim bloßen Lesen werden keine Daten an Dritte übertragen");
    expect(de).toContain("Alle Anfragen laufen über das Netzwerk von Cloudflare");
    // the cookie rows render as table rows, not as stray text
    const html = renderMarkdown(de, { lang: "de" }).html;
    expect(html).toMatch(/<td[^>]*><code>__cf_bm<\/code><\/td>/);
    expect(html).not.toMatch(/\$\{/); // no template leftovers
    expect((await getLegal("privacy", "en")).content).toContain("Delivery via Cloudflare");
    await updateSettings({ legal_cloudflare: false });
    expect(await generateLegal("privacy", "de")).not.toContain("Cloudflare");
    expect((await getLegal("privacy", "en")).content).not.toContain("Cloudflare");
  });

  it("terms and imprint can be switched off; the address is then no longer required", async () => {
    await updateSettings({ legal_terms_enabled: false, legal_imprint_enabled: false });
    const cfg = await getSettings();
    expect(isLegalEnabled("privacy", cfg)).toBe(true); // the privacy notice can't be switched off
    expect(isLegalEnabled("terms", cfg)).toBe(false);
    expect(isLegalEnabled("imprint", cfg)).toBe(false);
    expect(enabledLegalKeys(cfg)).toEqual(["privacy"]);
    expect(await missingOperatorFields()).toEqual(["operator_name", "operator_email"]);
    await updateSettings({ operator_name: "Alfons Test", operator_email: "wiki@example.org" });
    expect(await missingOperatorFields()).toEqual([]);
    const privacy = await generateLegal("privacy", "de");
    expect(privacy).toContain("Alfons Test");
    expect(privacy).not.toContain("[Bitte in den Einstellungen ergänzen]"); // no address placeholder
    // terms (if someone re-enables them later) don't link to a missing imprint
    expect(await generateLegal("terms", "de")).not.toContain("/imprint");
    expect(await generateLegal("terms", "en")).not.toContain("/imprint");
    await updateSettings({ legal_terms_enabled: true, legal_imprint_enabled: true });
    expect(await missingOperatorFields()).toEqual(["operator_address"]);
  });

  it("settings only accept booleans for the switches", async () => {
    expect(await updateSettings({ legal_imprint_enabled: "false" })).toMatchObject({ ok: false });
    expect(await updateSettings({ hosting_cloudflare: true })).toMatchObject({ ok: false }); // no such setting any more
  });

  it("describes sign-in with a provider only when one is set up — section, cookie and recipients", async () => {
    for (const lang of ["de", "en"] as const) {
      const md = await generateLegal("privacy", lang);
      expect(md).not.toContain("wiki_sso");
      expect(md).not.toContain("Microsoft"); // (Google appears anyway, as the YouTube provider)
    }
    // switched on but without a secret: not usable, so not described
    await updateSettings({ sso_google_enabled: true, sso_google_client_id: "123.apps.googleusercontent.com" });
    expect(await generateLegal("privacy", "en")).not.toContain("wiki_sso");
    await setSsoSecret("google", "s3cret-google");
    await updateSettings({
      sso_microsoft_enabled: true,
      sso_microsoft_client_id: "0b3f7c1e-0000-4000-8000-000000000001",
    });
    await setSsoSecret("microsoft", "s3cret-ms");
    const de = await generateLegal("privacy", "de");
    const en = await generateLegal("privacy", "en");
    expect(de).toMatch(/## \d+\. Anmeldung mit Microsoft oder Google\n/);
    expect(en).toMatch(/## \d+\. Signing in with Microsoft or Google\n/);
    expect(de).toContain(
      "| `wiki_sso` | schützt die Weiterleitung zur Anmeldung mit Microsoft oder Google und zurück | 10 Minuten |",
    );
    expect(en).toContain(
      "| `wiki_sso` | protects the hand-over to signing in with Microsoft or Google and back | 10 minutes |",
    );
    expect(en).toContain("Microsoft Corporation, USA) and Google (Google Ireland Limited");
    expect(en).toContain("and Microsoft or Google when you sign in with them.");
    expect(de).toContain("und Microsoft oder Google, wenn Sie sich darüber anmelden.");
    for (const md of [de, en]) {
      expect(consecutive(numbers(md))).toBe(true);
      // the cookie table still renders as one table with the new row in it
      const html = renderMarkdown(md).html;
      expect(html).toMatch(/<td[^>]*><code>wiki_sso<\/code><\/td>/);
      expect(html.match(/<table/g)?.length).toBe(1);
    }
    // a provider of your own is named as set up, without a claim about where it sends data
    await updateSettings({ sso_microsoft_enabled: false, sso_google_enabled: false });
    await updateSettings({
      sso_oidc_enabled: true,
      sso_oidc_name: "Keycloak",
      sso_oidc_issuer: "https://id.example.org/realms/main",
      sso_oidc_client_id: "wiki",
    });
    await setSsoSecret("oidc", "s3cret-oidc");
    const own = await generateLegal("privacy", "en");
    expect(own).toMatch(/## \d+\. Signing in with Keycloak\n/);
    expect(own).not.toContain("Data Privacy Framework on");
    expect(own).not.toContain("Microsoft");
    await updateSettings({ sso_oidc_enabled: false });
    expect(await generateLegal("privacy", "en")).not.toContain("wiki_sso");
  });
});
