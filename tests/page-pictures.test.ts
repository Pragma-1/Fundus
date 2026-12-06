import "./setup-env";
import { existsSync, mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { addUser, db } from "./pg";
import { now, one, run, sql } from "@/lib/db";
import { createPage, getPage, setPageAccess, updatePage } from "@/lib/pages";
import { emptyTrash, purgeOldTrash, purgeTrashItem, restoreFromTrash, trashPage } from "@/lib/trash";
import { saveVersion } from "@/lib/translation";
import { updateSettings } from "@/lib/settings";
import {
  adoptSharedMedia,
  deleteFolderMedia,
  deleteUnusedMedia,
  editableFolder,
  folderUsage,
  isPrivateMedia,
  listMedia,
  locateMedia,
  MEDIA_DIR,
  mediaFilesFor,
  mediaPath,
  mayViewMedia,
  newFolder,
  privateMedia,
  purgeDraftFolders,
  renameFolderMedia,
  shareMayView,
  storeUpload,
  sweepMediaDir,
  type MediaRow,
} from "@/lib/media";

const fx = (n: string) => readFileSync(path.join(import.meta.dirname, "fixtures", n));
const stream = (b: Buffer) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new Uint8Array(b));
      c.close();
    },
  });
const owner = await addUser("pp-owner", "admin", 1);
const admin = await addUser("pp-admin", "admin");
const ed = await addUser("pp-ed", "editor");
const ed2 = await addUser("pp-ed2", "editor");
const as = (id: number, role: string, isOwner = false) => ({ id, role, isOwner });
const up = (folder: string | null, userId = ed, name = "plan.png") =>
  storeUpload(stream(fx("meta.png")), 0, name, userId, folder);
const mk = (title: string, content = "", userId = ed, folder?: string) =>
  createPage({ level: 2, title, content, parentId: null, userId, folder });
const row = (name: string) => one<MediaRow>(sql`SELECT * FROM media WHERE name = ${name}`);

describe("every page has its own picture folder", () => {
  it("a new page takes the folder its editor uploaded into; nobody else's", async () => {
    const folder = newFolder();
    const m = await up(folder);
    expect(m.folder).toBe(folder);
    expect(existsSync(path.join(MEDIA_DIR(), "pages", folder, m.name))).toBe(true);
    expect(existsSync(path.join(MEDIA_DIR(), m.name))).toBe(false);
    // not saved yet: only the uploader sees it, and only they may use the folder
    expect(await mayViewMedia(m, 0, ed)).toBe(true);
    expect(await mayViewMedia(m, 2, owner)).toBe(false);
    expect(await editableFolder(folder, as(ed, "editor"))).toBeNull();
    await expect(editableFolder(folder, as(ed2, "editor"))).rejects.toThrow(/not found/);
    await expect(mk("Fremd", "", ed2, folder)).rejects.toThrow(/Invalid picture folder/);
    await expect(mk("Kaputt", "", ed, "../../etc")).rejects.toThrow(/Invalid picture folder/);
    const p = await mk("Lageplan", `![Plan](/media/${m.name})`, ed, folder);
    expect(p.folder).toBe(folder);
    expect(await mayViewMedia(m, 0, null)).toBe(true); // now it follows the page
    expect((await editableFolder(folder, as(ed2, "editor")))!.slug).toBe(p.slug);
    // a folder is a page's only once
    await expect(mk("Zweite", "", ed, folder)).rejects.toThrow(/Invalid picture folder/);
    // pages made without one get a fresh folder each
    const a = await mk("Ohne A");
    const b = await mk("Ohne B");
    expect(a.folder).toMatch(/^[0-9a-f]{32}$/);
    expect(a.folder).not.toBe(b.folder);
  });

  it("a page's pictures are exactly as private as the page", async () => {
    const p = await mk("Geheim");
    const m = await up(p.folder);
    await setPageAccess(p.id, 1, 0);
    expect(await mayViewMedia(m, 0, ed)).toBe(false);
    expect(await mayViewMedia(m, 1, admin)).toBe(true);
    expect(await isPrivateMedia(m.name, 0)).toBe(true);
    expect((await privateMedia(0)).has(m.name)).toBe(true);
    expect((await privateMedia(1, admin)).has(m.name)).toBe(false);
    // a public page showing a private page's picture doesn't make it public
    const pub = await mk("Öffentlich", `![x](/media/${m.name})`);
    expect(await mayViewMedia(m, 0, null)).toBe(false);
    // and a download (PDF, HTML) of the public page doesn't carry it either
    const files = await mediaFilesFor([pub.content], (x) => mayViewMedia(x, 0, null));
    expect(files.size).toBe(0);
    const forAdmin = await mediaFilesFor([pub.content], (x) => mayViewMedia(x, 1, admin));
    expect(forAdmin.get(m.name)).toBe(mediaPath(m));
    // the editor of a private page beyond their level can't reach its folder
    await expect(editableFolder(p.folder, as(ed, "editor"))).rejects.toThrow(/not found/);
    expect((await editableFolder(p.folder, as(admin, "admin")))!.id).toBe(p.id);
    // a shared link opens the pictures of the pages inside it, no others
    expect(await shareMayView(m, [p.id])).toBe(true);
    expect(await shareMayView(m, [pub.id])).toBe(false);
  });

  it("renaming and deleting work only inside the page's own folder", async () => {
    const a = await mk("Seite A");
    const b = await mk("Seite B");
    const ma = await up(a.folder, ed, "eins.png");
    const mb = await up(b.folder, ed2, "zwei.png");
    // another page's file isn't reachable through this page's folder
    await expect(renameFolderMedia(a.folder, mb.id, "x")).rejects.toThrow(/File not found/);
    await expect(deleteFolderMedia(a.folder, mb.id, as(admin, "admin"))).rejects.toThrow(/File not found/);
    expect((await renameFolderMedia(a.folder, ma.id, "  Übersicht <b>  ")).original_name).toBe("Übersicht b");
    await expect(renameFolderMedia(a.folder, ma.id, "  ")).rejects.toThrow(/Enter a name/);
    await expect(renameFolderMedia(a.folder, ma.id, 5)).rejects.toThrow(/Enter a name/);
    // deleting: the uploader or an administrator
    await expect(deleteFolderMedia(b.folder, mb.id, as(ed, "editor"))).rejects.toThrow(/uploader or an administrator/);
    const file = mediaPath(mb);
    expect(existsSync(file)).toBe(true);
    await deleteFolderMedia(b.folder, mb.id, as(ed2, "editor"));
    expect(existsSync(file)).toBe(false);
    expect(await row(mb.name)).toBeUndefined();
  });

  it("all language versions share the folder", async () => {
    await updateSettings({ language: "de" });
    const p = await mk("Mehrsprachig");
    const m = await up(p.folder);
    await updatePage(p.slug, {
      title: p.title,
      content: `![Bild](/media/${m.name})`,
      parentId: null,
      expectedRev: 1,
      userId: ed,
      level: 2,
    });
    await saveVersion({
      pageId: p.id,
      lang: "en",
      title: "Multilingual",
      content: `![Picture](/media/${m.name})`,
      expectedRev: 0,
      userId: ed,
    });
    expect((await folderUsage(p.id)).get(m.name)!.sort()).toEqual(["", "en"]);
  });

  it("a deleted page keeps its pictures in the trash; deleted for good, the folder goes", async () => {
    const p = await mk("Wegwerf");
    const m = await up(p.folder);
    const dir = path.join(MEDIA_DIR(), "pages", p.folder);
    await trashPage(p.slug, ed);
    expect(existsSync(mediaPath(m))).toBe(true);
    await expect(editableFolder(p.folder, as(ed, "editor"))).rejects.toThrow(/in the trash/);
    const item = (await one<{ id: number; folder: string }>(
      sql`SELECT id, folder FROM trash WHERE page_id = ${p.id}`,
    ))!;
    expect(item.folder).toBe(p.folder);
    // back from the trash: the same folder, the pictures still there
    const back = await restoreFromTrash(item.id, 2);
    expect(back.page.folder).toBe(p.folder);
    expect(await mayViewMedia(m, 0, null)).toBe(true);
    // gone for good: files, entries and folder
    await trashPage(back.page.slug, ed);
    const again = (await one<{ id: number }>(sql`SELECT id FROM trash WHERE folder = ${p.folder}`))!;
    await purgeTrashItem(again.id, 2);
    expect(existsSync(dir)).toBe(false);
    expect(await row(m.name)).toBeUndefined();
  });

  it("emptying the trash and the 30-day clean-up take the folders along", async () => {
    const a = await mk("Alt A");
    const b = await mk("Alt B");
    const ma = await up(a.folder);
    const mb = await up(b.folder);
    await trashPage(a.slug, ed);
    await trashPage(b.slug, ed);
    await run(sql`UPDATE trash SET deleted_at = ${now() - 31 * 86400} WHERE folder = ${a.folder}`);
    expect(await purgeOldTrash()).toBe(1);
    expect(existsSync(mediaPath(ma))).toBe(false);
    expect(existsSync(mediaPath(mb))).toBe(true);
    await emptyTrash(2);
    expect(existsSync(mediaPath(mb))).toBe(false);
    expect(existsSync(path.join(MEDIA_DIR(), "pages", b.folder))).toBe(false);
  });

  it("the folder of a page that has it again (a restored backup) is never deleted with a trash item", async () => {
    const p = await mk("Doppelt");
    const m = await up(p.folder);
    await trashPage(p.slug, ed);
    const item = (await one<{ id: number }>(sql`SELECT id FROM trash WHERE folder = ${p.folder}`))!;
    // a page with the same folder comes back from elsewhere meanwhile
    await run(
      sql`INSERT INTO pages(slug, title, content, created_at, updated_at, folder)
          VALUES ('doppelt-2', 'Doppelt', '', ${now()}, ${now()}, ${p.folder})`,
    );
    await purgeTrashItem(item.id, 2);
    expect(existsSync(mediaPath(m))).toBe(true);
    expect(await row(m.name)).toBeTruthy();
  });

  it("pictures of a page that is never saved are gone after a day; delete unused leaves them alone", async () => {
    const folder = newFolder();
    const m = await up(folder);
    expect((await listMedia()).find((x) => x.id === m.id)!.place).toBe("draft");
    await deleteUnusedMedia();
    expect(await row(m.name)).toBeTruthy();
    expect(await purgeDraftFolders()).toBe(0);
    await run(sql`UPDATE media SET created_at = ${now() - 2 * 86400} WHERE id = ${m.id}`);
    // a page's folder is never a draft, however old its files are
    const p = await mk("Bleibt");
    const kept = await up(p.folder);
    await run(sql`UPDATE media SET created_at = ${now() - 2 * 86400} WHERE id = ${kept.id}`);
    expect(await purgeDraftFolders()).toBe(1);
    expect(await row(m.name)).toBeUndefined();
    expect(existsSync(path.join(MEDIA_DIR(), "pages", folder))).toBe(false);
    expect(await row(kept.name)).toBeTruthy();
  });

  it("files from before folders move into the page that shows them; shared ones stay the wiki's", async () => {
    const one1 = await up(null, admin, "einzeln.png");
    const two = await up(null, admin, "doppelt.png");
    const look = await up(null, admin, "hintergrund.png");
    const p = await mk("Alleine", `![e](/media/${one1.name}) ![d](/media/${two.name}) ![h](/media/${look.name})`);
    const q = await mk("Mit", `![d](/media/${two.name})`);
    await db()
      .prepare(
        "INSERT INTO settings(key, value) VALUES ('custom_css', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      )
      .run(`body{background:url(/media/${look.name})}`);
    expect(await adoptSharedMedia()).toBe(1);
    expect((await row(one1.name))!.folder).toBe(p.folder);
    expect(existsSync(path.join(MEDIA_DIR(), "pages", p.folder, one1.name))).toBe(true);
    expect(existsSync(path.join(MEDIA_DIR(), one1.name))).toBe(false);
    expect((await row(two.name))!.folder).toBeNull();
    expect((await row(look.name))!.folder).toBeNull();
    expect(await adoptSharedMedia()).toBe(0); // nothing left to do
    // once only one page shows it, it moves too
    await updatePage(q.slug, { title: q.title, content: "", parentId: null, expectedRev: 1, userId: ed, level: 2 });
    expect(await adoptSharedMedia()).toBe(1);
    expect((await row(two.name))!.folder).toBe(p.folder);
    await db().prepare("DELETE FROM settings WHERE key = 'custom_css'").run();
  });

  it("a move cut short is found and finished; strays in page folders are swept", async () => {
    const p = await mk("Umzug");
    const m = await up(null, admin, "umzug.png");
    // the database says it's in the page's folder, the file is still at the top (crash after the commit)
    await run(sql`UPDATE media SET folder = ${p.folder} WHERE id = ${m.id}`);
    const top = path.join(MEDIA_DIR(), m.name);
    expect(locateMedia({ ...m, folder: p.folder })).toBe(top);
    await sweepMediaDir();
    expect(existsSync(top)).toBe(false);
    expect(locateMedia({ ...m, folder: p.folder })).toBe(mediaPath({ ...m, folder: p.folder }));
    // a file in a page folder without an entry (and old enough) is a stray
    const stray = path.join(MEDIA_DIR(), "pages", p.folder, "strayfilestrayfile01.png");
    writeFileSync(stray, fx("meta.png"));
    const old = Date.now() / 1000 - 3600;
    utimesSync(stray, old, old);
    const r = await sweepMediaDir();
    expect(r.count).toBeGreaterThanOrEqual(1);
    expect(existsSync(stray)).toBe(false);
    // an empty folder nothing refers to goes too
    const lonely = path.join(MEDIA_DIR(), "pages", newFolder());
    mkdirSync(lonely);
    utimesSync(lonely, old, old);
    await sweepMediaDir();
    expect(existsSync(lonely)).toBe(false);
    // and a page's (empty) folder only when nothing refers to it
    const own = path.join(MEDIA_DIR(), "pages", p.folder);
    renameSync(mediaPath({ ...m, folder: p.folder }), path.join(MEDIA_DIR(), "pages", "elsewhere.png"));
    utimesSync(own, old, old);
    await sweepMediaDir();
    expect(existsSync(own)).toBe(true); // the page and its entry still point there
  });

  it("files of the wiki itself and of trash folders keep their rules", async () => {
    const p = await mk("Papierkorb privat");
    const m = await up(p.folder);
    await setPageAccess(p.id, 2, 0);
    await trashPage(p.slug, owner);
    expect(await mayViewMedia(m, 1, admin)).toBe(false);
    expect(await mayViewMedia(m, 2, owner)).toBe(true);
    expect((await privateMedia(1, admin)).has(m.name)).toBe(true);
    expect((await listMedia()).find((x) => x.id === m.id)!.place).toBe("trash");
    // the wiki's own (a background): visible to readers when nothing private is all that shows it
    const bg = await up(null, admin, "bg.png");
    expect(await mayViewMedia(bg, 0, null)).toBe(true);
    expect((await listMedia()).find((x) => x.id === bg.id)!.place).toBe("wiki");
    expect((await getPage("papierkorb-privat")) ?? null).toBeNull();
  });
});
