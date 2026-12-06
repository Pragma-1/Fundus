import { rmSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { api, json } from "@/lib/api";
import { consume } from "@/lib/rate-limit";
import { receiveUpload } from "@/lib/transfer";
import { decodeHtml, HTML_LIMITS, htmlToMarkdown } from "@/lib/html-import";
import { editableFolder, MEDIA_DIR, newFolder, storeImageBuffer } from "@/lib/media";
import { LIMITS } from "@/lib/config";
import { HttpError } from "@/lib/validate";
export const dynamic = "force-dynamic";

let running = 0;

/**
 * Turns an HTML file into Markdown for the editor (new page or "open a file"): nothing is saved as
 * a page here — the editor shows the result, the person saves it. Pictures inside the file are
 * stored like uploads, in the folder of the page being edited (?folder=…; they'd be uploaded the
 * same way when pasted into the editor). Body: the file itself.
 */
export const POST = api("editor", async ({ req, user, t }) => {
  if (!req.body) throw new HttpError(400, "Empty request.");
  const folder = req.nextUrl.searchParams.get("folder") ?? newFolder();
  await editableFolder(folder, user!);
  if (!(await consume(`import-html:${user!.id}`, 30, 3600))) throw new HttpError(429, "Slow down a little.");
  if (running >= 2) throw new HttpError(503, "The server is busy. Try again in a moment.");
  running++;
  let file: string | null = null;
  try {
    file = await receiveUpload(req.body, Number(req.headers.get("content-length") || 0), {
      cap: HTML_LIMITS.file,
      dir: path.join(/* turbopackIgnore: true */ MEDIA_DIR(), ".import"),
    });
    if (statSync(/* turbopackIgnore: true */ file).size > HTML_LIMITS.file)
      throw new HttpError(413, "This file is too large.");
    const r = htmlToMarkdown(decodeHtml(readFileSync(/* turbopackIgnore: true */ file)));
    let content = r.markdown;
    const warnings = [...r.warnings];
    let stored = 0;
    for (const [placeholder, img] of r.images) {
      let name: string | null = null;
      const ref = new RegExp(`!\\[((?:\\\\.|[^\\]\\\\])*)\\]\\(/media/${placeholder.replace(/\./g, "\\.")}\\)`, "g");
      // named after its description in the text, if it has one
      const alt = ref.exec(content)?.[1]?.replace(/\\(.)/g, "$1").trim() || null;
      try {
        name = (await storeImageBuffer(img.data, alt, user!.id, folder)).name;
        stored++;
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        warnings.push(e.message);
      }
      ref.lastIndex = 0;
      content = content.replace(ref, (_m, alt: string) => (name ? `![${alt}](/media/${name})` : alt));
    }
    if (Buffer.byteLength(content) > LIMITS.pageBytes) throw new HttpError(413, "This page is too large.");
    return json({
      title: r.title,
      content,
      images: stored,
      folder,
      warnings: [...new Set(warnings)].slice(0, 20).map((w) => t(w)),
    });
  } finally {
    running--;
    if (file) rmSync(file, { force: true });
  }
});
