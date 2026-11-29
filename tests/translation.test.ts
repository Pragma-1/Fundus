import "./setup-env";
import { FREE_KEY, PRO_KEY, startDeeplMock, type DeeplMock } from "./deepl-mock.mjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addUser, db } from "./pg";
import { createPage, updatePage } from "@/lib/pages";
import { getSettings, updateSettings } from "@/lib/settings";
import { DeeplError, deeplTranslate, deeplUsage, keyKind, setDeeplKey, deeplKey, validKey } from "@/lib/deepl";
import {
  deeplAvailable,
  deeplDraft,
  deeplStatus,
  deleteVersion,
  getVersion,
  getVersionRevision,
  listVersionRevisions,
  originalLang,
  pageLangOf,
  restoreVersionRevision,
  saveVersion,
  sendLevel,
  setPageLang,
  versionLangs,
  versionTitles,
} from "@/lib/translation";
import { search } from "@/lib/search";
import { generateLegal } from "@/lib/legal";
import { listTrash, purgeTrashItem, restoreFromTrash, trashPage } from "@/lib/trash";
import { recentChanges } from "@/lib/pages";
import { shownPage } from "@/lib/system-pages";
import { exportUserData } from "@/lib/admin";
import { listMedia, privateMedia } from "@/lib/media";

/* DeepL's stand-in (see deepl-mock.mjs): "Hallo" → "EnHallo", and every request is recorded. */
let deepl: DeeplMock;
const PRO = PRO_KEY;
const FREE = FREE_KEY;
const setMode = (m: DeeplMock["mode"]) => (deepl.mode = m);

beforeAll(async () => {
  deepl = await startDeeplMock();
  process.env.WIKI_DEEPL_API_URL = deepl.url;
});
afterAll(async () => {
  await deepl?.close();
  delete process.env.WIKI_DEEPL_API_URL;
});

let uid = 0;
const texts = () => deepl.texts();
const translateCalls = () => deepl.seen.filter((r) => r.path === "/v2/translate");

const DE_PAGE = [
  "# Übersicht",
  "",
  "Das ist ein **wichtiger** Absatz mit einem [Link](https://example.org/geheim-in-der-url) und `geheimerCode()`.",
  "",
  "```js",
  "const passwort = 42;",
  "```",
  "",
  "Der zweite Absatz und ein Verweis auf [[startseite|die Startseite]].",
  "",
  "- Ein Punkt",
  "- Noch ein Punkt",
].join("\n");

describe("DeepL client", () => {
  beforeEach(() => {
    setMode("ok");
  });
  it("recognises keys and their kind, and never accepts anything else as one", () => {
    expect(validKey(PRO)).toBe(true);
    expect(validKey(FREE)).toBe(true);
    expect(validKey("short")).toBe(false);
    expect(validKey(`${PRO}\nX-Evil: 1`)).toBe(false);
    expect(validKey(`${PRO} `)).toBe(false);
    expect(keyKind(FREE)).toBe("free");
    expect(keyKind(PRO)).toBe("pro");
  });
  it("stores the key encrypted and removes it", async () => {
    await setDeeplKey(PRO);
    const row = await db().prepare("SELECT value FROM settings WHERE key = 'deepl_key_enc'").get();
    expect(String(row!.value)).not.toContain(PRO);
    expect(await deeplKey()).toBe(PRO);
    await setDeeplKey(null);
    expect(await deeplKey()).toBeNull();
  });
  it("sends the key in the header, splits long lists and tells the errors apart", async () => {
    deepl.seen.length = 0;
    expect(await deeplUsage(PRO)).toEqual({ used: 1234, limit: 500000 });
    expect(deepl.seen[0].auth).toBe(`DeepL-Auth-Key ${PRO}`);
    const many = Array.from({ length: 120 }, (_, i) => `Wort ${i}`);
    const r = await deeplTranslate(PRO, many, { source: "de", target: "en" });
    expect(r.texts).toHaveLength(120);
    expect(r.texts[7]).toBe("EnWort 7");
    const calls = translateCalls();
    expect(calls.map((c) => (c.body!.text as string[]).length)).toEqual([50, 50, 20]);
    expect(calls[0].body).toMatchObject({
      target_lang: "EN-GB",
      source_lang: "DE",
      tag_handling: "xml",
      non_splitting_tags: ["t", "x"],
    });
    setMode("quota");
    await expect(deeplUsage(PRO)).rejects.toMatchObject({ kind: "quota" });
    setMode("busy");
    await expect(deeplUsage(PRO)).rejects.toMatchObject({ kind: "later" });
    setMode("huge");
    await expect(deeplUsage(PRO)).rejects.toThrow("DeepL’s answer is too large.");
    setMode("key");
    await expect(deeplUsage(PRO)).rejects.toBeInstanceOf(DeeplError);
    await expect(deeplUsage(PRO)).rejects.toMatchObject({ kind: "key" });
  });
  it("only talks to a test address over https or on 127.0.0.1", async () => {
    const saved = process.env.WIKI_DEEPL_API_URL;
    try {
      process.env.WIKI_DEEPL_API_URL = "http://example.org";
      await expect(deeplUsage(PRO)).rejects.toThrow(/must be https/);
      process.env.WIKI_DEEPL_API_URL = "ftp://127.0.0.1";
      await expect(deeplUsage(PRO)).rejects.toThrow(/must be https/);
    } finally {
      process.env.WIKI_DEEPL_API_URL = saved;
    }
  });
});

describe("language versions", () => {
  let page: Awaited<ReturnType<typeof createPage>>;
  beforeAll(async () => {
    uid = await addUser("tr-owner", "admin", 1);
    page = await createPage({
      level: 2,
      title: "Übersicht der Abläufe",
      content: DE_PAGE,
      parentId: null,
      userId: uid,
    });
  });
  const cur = async () =>
    (await db().prepare("SELECT id, slug, rev, lang FROM pages WHERE id = ?").get(page.id)) as {
      id: number;
      slug: string;
      rev: number;
      lang: "de" | "en" | null;
    };

  it("a page without a language is in the wiki's default language, and has no versions", async () => {
    expect((await getSettings()).language).toBe("en");
    expect(originalLang({ lang: null }, { language: "en" })).toBe("en");
    expect(originalLang({ lang: "de" }, { language: "en" })).toBe("de");
    expect(pageLangOf(undefined)).toBeUndefined();
    expect(pageLangOf("de")).toBe("de");
    expect(() => pageLangOf("fr")).toThrow();
    await setPageLang(page.id, "de");
    expect(await versionLangs(await cur())).toEqual([]);
    expect(await getVersion(await cur(), "en")).toBeNull();
    expect(await getVersion(await cur(), "de")).toBeNull();
  });

  it("an editor writes a version: a document of its own, shown to readers in its language only", async () => {
    await expect(
      saveVersion({ pageId: page.id, lang: "de", title: "x", content: "x", expectedRev: 0, userId: uid }),
    ).rejects.toMatchObject({ status: 400 });
    const r = await saveVersion({
      pageId: page.id,
      lang: "en",
      title: "Overview of processes",
      content: "# Overview\n\nThis is an **important** paragraph.",
      expectedRev: 0,
      userId: uid,
      comment: "first English version",
    });
    expect(r.rev).toBe(1);
    const p = await cur();
    const v = (await getVersion(p, "en"))!;
    expect(v).toMatchObject({ lang: "en", original: "de", title: "Overview of processes", rev: 1, outdated: false });
    expect(v.updatedBy).toBe("tr-owner");
    expect(await versionLangs(p)).toEqual(["en"]);
    // English readers get the version, German readers the original
    const en = await shownPage({ ...page, ...p }, "en");
    expect(en.page.title).toBe("Overview of processes");
    expect(en.version?.lang).toBe("en");
    const de = await shownPage({ ...page, ...p }, "de");
    expect(de.page.title).toBe("Übersicht der Abläufe");
    expect(de.version).toBeNull();
    expect(de.versions).toEqual(["en"]);
    // asking for a language explicitly
    expect((await shownPage({ ...page, ...p }, "en", { show: "de" })).page.title).toBe("Übersicht der Abläufe");
    expect((await shownPage({ ...page, ...p }, "de", { show: "en" })).page.title).toBe("Overview of processes");
    expect((await versionTitles("en")).get(page.slug)).toBe("Overview of processes");
    expect((await versionTitles("de")).has(page.slug)).toBe(false);
  });

  it("has its own history, conflict detection and restore", async () => {
    await expect(
      saveVersion({ pageId: page.id, lang: "en", title: "x", content: "x", expectedRev: 0, userId: uid }),
    ).rejects.toMatchObject({ status: 409 });
    await saveVersion({
      pageId: page.id,
      lang: "en",
      title: "Overview",
      content: "Rewritten.",
      expectedRev: 1,
      userId: uid,
    });
    await expect(
      saveVersion({ pageId: page.id, lang: "en", title: "y", content: "y", expectedRev: 1, userId: uid }),
    ).rejects.toMatchObject({ status: 409 });
    const revs = await listVersionRevisions(page.id, "en");
    expect(revs.map((r) => [r.rev, r.title, r.comment])).toEqual([
      [2, "Overview", null],
      [1, "Overview of processes", "first English version"],
    ]);
    expect((await getVersionRevision(page.id, "en", 1))!.content).toContain("**important**");
    const r = await restoreVersionRevision(await cur(), "en", 1, { expectedRev: 2, userId: uid });
    expect(r.rev).toBe(3);
    const v = (await getVersion(await cur(), "en"))!;
    expect(v.title).toBe("Overview of processes");
    expect((await listVersionRevisions(page.id, "en"))[0]).toMatchObject({ rev: 3, restored_from: 1 });
    await expect(restoreVersionRevision(await cur(), "en", 3, { expectedRev: 3, userId: uid })).rejects.toMatchObject({
      status: 409,
    });
    // the page's own history is untouched
    expect((await cur()).rev).toBe(1);
  });

  it("tells when the original changed after the version was saved, until it is saved again", async () => {
    await updatePage(page.slug, {
      title: "Übersicht der Abläufe",
      content: DE_PAGE + "\n\nNeuer Absatz.",
      parentId: null,
      expectedRev: 1,
      userId: uid,
      level: 2,
    });
    let v = (await getVersion(await cur(), "en"))!;
    expect(v).toMatchObject({ outdated: true, sourceRev: 1 });
    await saveVersion({
      pageId: page.id,
      lang: "en",
      title: v.title,
      content: v.content + "\n\nNew paragraph.",
      expectedRev: v.rev,
      userId: uid,
    });
    v = (await getVersion(await cur(), "en"))!;
    expect(v).toMatchObject({ outdated: false, sourceRev: 2 });
  });

  it("shows up in recent changes, marked with its language, in saving order", async () => {
    const rows = await recentChanges(2, 10);
    expect(rows[0]).toMatchObject({ slug: page.slug, lang: "en", rev: 4 });
    expect(rows[1]).toMatchObject({ slug: page.slug, lang: null, rev: 2 });
    expect(rows.slice(0, 6).map((r) => r.lang)).toEqual(["en", null, "en", "en", "en", null]);
    // paging by id across both kinds
    const older = await recentChanges(2, 10, rows[1].id);
    expect(older[0]).toMatchObject({ lang: "en", rev: 3 });
  });

  it("is found in the reader's language; the original in its own", async () => {
    const en = await search("processes", { level: 2, lang: "en" });
    expect(en.hits.map((h) => h.slug)).toContain(page.slug);
    expect(
      en.hits
        .find((h) => h.slug === page.slug)!
        .title.map((x) => x.t)
        .join(""),
    ).toBe("Overview of processes");
    expect((await search("processes", { level: 2, lang: "de" })).hits.map((h) => h.slug)).not.toContain(page.slug);
    expect((await search("Abläufe", { level: 2, lang: "de" })).hits.map((h) => h.slug)).toContain(page.slug);
  });

  it("the page's language can't become one it has a version in", async () => {
    await expect(setPageLang(page.id, "en")).rejects.toMatchObject({ status: 409 });
    expect((await cur()).lang).toBe("de");
  });

  it("goes to the trash with the page and comes back with its history", async () => {
    const before = await listVersionRevisions(page.id, "en");
    await trashPage(page.slug, uid);
    expect(await db().prepare("SELECT 1 FROM page_translations WHERE page_id = ?").get(page.id)).toBeUndefined();
    const item = (await listTrash(2)).find((x) => x.slug === page.slug)!;
    expect(
      (await db()
        .prepare("SELECT COUNT(*)::int AS n FROM trash_translation_revisions WHERE trash_id = ?")
        .get(item.id))!.n,
    ).toBe(before.length);
    const { page: back } = await restoreFromTrash(item.id, 2);
    expect(back.lang).toBe("de");
    const v = (await getVersion(back, "en"))!;
    expect(v.title).toBe("Overview of processes");
    expect((await listVersionRevisions(back.id, "en")).map((r) => r.rev)).toEqual(before.map((r) => r.rev));
    expect((await search("processes", { level: 2, lang: "en" })).hits.map((h) => h.slug)).toContain(page.slug);
    page = back;
  });

  it("a page without a language gets the wiki's default fixed with its first version; purged with the page", async () => {
    const p = await createPage({ level: 2, title: "Short", content: "This is short.", parentId: null, userId: uid });
    // the wiki is English: a page without a language is English, so German is a version
    await saveVersion({
      pageId: p.id,
      lang: "de",
      title: "Kurz",
      content: "Das ist kurz.",
      expectedRev: 0,
      userId: uid,
    });
    const row = (await db().prepare("SELECT id, rev, lang FROM pages WHERE id = ?").get(p.id)) as {
      id: number;
      rev: number;
      lang: "de" | "en" | null;
    };
    expect(row.lang).toBe("en");
    expect(await versionLangs(row)).toEqual(["de"]);
    // the wiki's language changing later doesn't turn the German version into the original's language
    await updateSettings({ language: "de" });
    expect((await getVersion(row, "de"))?.title).toBe("Kurz");
    await updateSettings({ language: "en" });
    await trashPage(p.slug, uid);
    const item = (await listTrash(2)).find((x) => x.slug === p.slug)!;
    await purgeTrashItem(item.id, 2);
    for (const t of ["trash_translations", "trash_translation_revisions"])
      expect((await db().prepare(`SELECT COUNT(*)::int AS n FROM ${t} WHERE trash_id = ?`).get(item.id))!.n).toBe(0);
  });

  it("is in the author's data export", async () => {
    const data = (await exportUserData(uid, 2)) as unknown as {
      language_versions_written: { slug: string; lang: string }[];
    };
    expect(data.language_versions_written.some((r) => r.slug === page.slug && r.lang === "en")).toBe(true);
  });

  it("files only a version shows count as used, and as private as its page", async () => {
    const pic = "abcdefghijklmnopq.png";
    await db()
      .prepare("INSERT INTO media(name, mime, kind, size, created_at) VALUES (?, 'image/png', 'image', 1, 0)")
      .run(pic);
    const priv = await createPage({
      level: 2,
      access: 2,
      title: "Geheim",
      content: "Text.",
      parentId: null,
      userId: uid,
    });
    await saveVersion({
      pageId: priv.id,
      lang: "de",
      title: "Geheim",
      content: `![x](/media/${pic})`,
      expectedRev: 0,
      userId: uid,
    });
    const m = (await listMedia()).find((x) => x.name === pic)!;
    expect(m.used_in).toBe(1);
    expect((await privateMedia(0)).has(pic)).toBe(true);
    expect((await privateMedia(2)).has(pic)).toBe(false);
  });

  it("deleting a version removes it with its history; the page stays", async () => {
    await deleteVersion(page.id, "en", page.slug);
    expect(await getVersion(await cur(), "en")).toBeNull();
    expect(
      await db().prepare("SELECT 1 FROM page_translation_revisions WHERE page_id = ?").get(page.id),
    ).toBeUndefined();
    expect(await db().prepare("SELECT 1 FROM search_idx_tr WHERE page_id = ?").get(page.id)).toBeUndefined();
    expect((await cur()).rev).toBe(2);
    await expect(deleteVersion(page.id, "en", page.slug)).rejects.toMatchObject({ status: 404 });
    // now the page may be English
    await setPageLang(page.id, "en");
    expect((await cur()).lang).toBe("en");
    await setPageLang(page.id, "de");
  });
});

describe("built-in pages", () => {
  it("unedited, they are built-in in every language, also the one they are stored in", async () => {
    const { syncSystemPages, seedPages } = await import("@/lib/seed");
    const owner = await addUser("seed-owner", "admin", 0);
    await seedPages(owner, "en");
    await syncSystemPages("en");
    const p = (await db()
      .prepare("SELECT id, slug, title, content, rev, lang FROM pages WHERE system_key = 'welcome'")
      .get()) as {
      id: number;
      slug: string;
      title: string;
      content: string;
      rev: number;
      lang: null;
    };
    for (const l of ["de", "en"] as const) {
      const s = await shownPage(p, l);
      expect(s.builtin).toBe(true);
      expect(s.versions).toEqual([]);
    }
    expect((await shownPage(p, "de")).page.title).toBe("Willkommen");
    expect((await shownPage(p, "en")).page.title).toBe("Welcome");
  });
});

describe("drafts by DeepL", () => {
  let page: Awaited<ReturnType<typeof createPage>>;
  beforeAll(async () => {
    page = await createPage({
      level: 2,
      title: "Übersicht der Abläufe",
      content: DE_PAGE,
      parentId: null,
      userId: uid,
    });
    await setPageLang(page.id, "de");
    page = { ...page, lang: "de" };
  });
  beforeEach(() => setMode("ok"));

  it("is only there with a key", async () => {
    await setDeeplKey(null);
    expect(await deeplAvailable(page.id)).toBe("no-key");
    await expect(deeplDraft(page, "en")).rejects.toMatchObject({ status: 400 });
    await setDeeplKey(PRO);
    expect(await deeplAvailable(page.id)).toBe("ok");
  });

  it("translates title and text, sends only words, saves nothing", async () => {
    deepl.seen.length = 0;
    const d = await deeplDraft(page, "en");
    expect(d.title).toBe("EnÜbersicht Ender EnAbläufe");
    expect(d.content).toContain("**Enwichtiger**");
    expect(d.content).toContain("[EnLink](https://example.org/geheim-in-der-url)");
    expect(d.content).toContain("`geheimerCode()`");
    expect(d.content).toContain("const passwort = 42;");
    expect(d.content).toContain("[[startseite|Endie EnStartseite]]");
    expect(d.content).toMatch(/^- EnEin EnPunkt$/m);
    expect(d.untranslated).toBe(0);
    const sent = texts().join("\n");
    for (const secret of ["example.org", "geheim-in-der-url", "geheimerCode", "passwort", "startseite|"])
      expect(sent).not.toContain(secret);
    expect(translateCalls()).toHaveLength(1);
    expect(translateCalls()[0].body).toMatchObject({ source_lang: "DE", target_lang: "EN-GB", context: page.title });
    expect(await getVersion(page, "en")).toBeNull();
    await expect(deeplDraft(page, "de")).rejects.toMatchObject({ status: 400 });
  });

  it("a paragraph too long for one request stays in the original", async () => {
    const long = "Das ist ein langer Satz. ".repeat(4500); // ~110 kB in one paragraph
    const p = await createPage({
      level: 2,
      title: "Lang",
      content: `Der erste Absatz ist kurz.\n\n${long}\n\nDer letzte Absatz ist auch kurz.`,
      parentId: null,
      userId: uid,
    });
    await setPageLang(p.id, "de");
    deepl.seen.length = 0;
    const d = await deeplDraft({ ...p, lang: "de" }, "en");
    expect(d.untranslated).toBe(1);
    expect(d.content).toContain("EnDer Enerste EnAbsatz");
    expect(d.content).toContain(long.trim());
    expect(d.content).toContain("EnDer Enletzte EnAbsatz");
    expect(texts().some((x) => x.length > 100_000)).toBe(false);
  });

  it("only for pages up to the level the owner allows; with a free key only public ones", async () => {
    const admins = await createPage({
      level: 2,
      access: 1,
      title: "Intern",
      content: "Das ist intern.",
      parentId: null,
      userId: uid,
    });
    const cfg = await getSettings();
    expect(sendLevel({ ...cfg, translation_max_access: 2 }, "free")).toBe(0);
    expect(sendLevel({ ...cfg, translation_max_access: 1 }, "pro")).toBe(1);
    await updateSettings({ translation_max_access: 0 });
    expect(await deeplAvailable(admins.id)).toBe("private");
    deepl.seen.length = 0;
    await expect(deeplDraft(admins, "de")).rejects.toMatchObject({ status: 403 });
    expect(deepl.seen).toHaveLength(0);
    await updateSettings({ translation_max_access: 1 });
    expect(await deeplAvailable(admins.id)).toBe("ok");
    await setDeeplKey(FREE);
    expect(await deeplAvailable(admins.id)).toBe("private");
    await expect(deeplDraft(admins, "de")).rejects.toMatchObject({ status: 403 });
    expect(await deeplAvailable(page.id)).toBe("ok");
    await setDeeplKey(PRO);
    await updateSettings({ translation_max_access: 0 });
  });

  it("passes DeepL's errors on", async () => {
    setMode("quota");
    await expect(deeplDraft(page, "en")).rejects.toMatchObject({ kind: "quota" });
    setMode("ok");
  });

  it("the status shows the key's kind and the usage, never the key", async () => {
    const st = await deeplStatus(true);
    expect(st).toMatchObject({ keySet: true, keyKind: "pro", usage: { used: 1234, limit: 500000 }, error: null });
    expect(JSON.stringify(st)).not.toContain(PRO);
    setMode("key");
    expect((await deeplStatus(true)).error).toBe("DeepL refused the API key.");
    setMode("ok");
  });
});

describe("the privacy notice", () => {
  it("names DeepL only while a key is set, as the key's kind allows", async () => {
    await setDeeplKey(null);
    for (const lang of ["de", "en"] as const) expect(await generateLegal("privacy", lang)).not.toContain("DeepL");

    await setDeeplKey(PRO);
    const dePro = await generateLegal("privacy", "de");
    expect(dePro).toMatch(/## \d+\. Übersetzungen/);
    expect(dePro).toContain("DeepL SE (Maarweg 165, 50825 Köln, Deutschland)");
    expect(dePro).toContain("Nur dann, auf ihre Anforderung");
    expect(dePro).toContain("als Auftragsverarbeiter (Art. 28 DSGVO)");
    expect(dePro).toContain(", DeepL für Übersetzungsentwürfe)");
    expect(dePro).not.toContain("DeepL API Free");
    const enPro = await generateLegal("privacy", "en");
    expect(enPro).toMatch(/## \d+\. Translations/);
    expect(enPro).toContain("acts as a processor (Art. 28 GDPR)");

    await setDeeplKey(FREE);
    const deFree = await generateLegal("privacy", "de");
    expect(deFree).toContain("DeepL API Free");
    expect(deFree).toContain("zum Trainieren und Verbessern seiner Dienste");
    expect(deFree).not.toContain("DeepL ist dabei als Auftragsverarbeiter");
    expect(deFree).not.toContain(", DeepL für Übersetzungsentwürfe)");
    expect(deFree).toContain("kann außerdem DeepL erhalten");
    const enFree = await generateLegal("privacy", "en");
    expect(enFree).toContain("use them to train and improve its services");
    for (const md of [dePro, enPro, deFree, enFree]) {
      const ns = [...md.matchAll(/^## (\d+)\./gm)].map((m) => Number(m[1]));
      expect(ns.every((n, i) => n === i + 1)).toBe(true);
    }
    await setDeeplKey(PRO);
  });
});
