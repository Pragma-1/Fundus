import { createReadStream, statSync } from "node:fs";
import { Readable } from "node:stream";
import { getMediaByName, locateMedia, type MediaRow } from "./media";
import { HttpError } from "./validate";

export const MEDIA_FILE_NAME = /^[A-Za-z0-9_-]{16,40}\.(?:png|jpg|gif|webp|mp4|webm|ogv|mov)$/;

/** A stored file by its name in an address, or undefined. */
export const findMedia = async (name: string) => (MEDIA_FILE_NAME.test(name) ? getMediaByName(name) : undefined);

/** Saved under the picture's own name (as renamed on its page); the stored name for old clients. */
function disposition(m: MediaRow): string {
  const ext = m.name.slice(m.name.lastIndexOf("."));
  const base = (m.original_name ?? "").replace(/\.[A-Za-z0-9]{1,5}$/, "").trim();
  return base
    ? `inline; filename="${m.name}"; filename*=UTF-8''${encodeURIComponent(base + ext).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())}`
    : `inline; filename="${m.name}"`;
}

/**
 * Sends an uploaded file (with HTTP ranges for video). The caller has checked that the person may
 * see it. A sandbox CSP makes sure a file can never run script, even if a browser were tricked
 * into rendering it as a document.
 */
export async function serveMedia(
  name: string | MediaRow,
  req: Request,
  extra: Record<string, string> = {},
): Promise<Response> {
  const m = typeof name === "string" ? await findMedia(name) : name;
  if (!m) throw new HttpError(404, "File not found.");
  const file = locateMedia(m);
  let size: number;
  try {
    if (!file) throw new Error("missing");
    size = statSync(file).size;
  } catch {
    throw new HttpError(404, "File not found.");
  }
  const headers: Record<string, string> = {
    "Content-Type": m.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Disposition": disposition(m),
    "Referrer-Policy": "no-referrer",
    ...extra,
  };
  const range = req.headers.get("range");
  if (range) {
    const r = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    let start = r && r[1] !== "" ? Number(r[1]) : NaN,
      end = r && r[2] !== "" ? Number(r[2]) : size - 1;
    if (r && r[1] === "" && r[2] !== "") {
      start = Math.max(0, size - Number(r[2]));
      end = size - 1;
    }
    if (!r || !Number.isSafeInteger(start) || start > end || start >= size) {
      return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
    }
    end = Math.min(end, size - 1);
    const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream;
    return new Response(body, {
      status: 206,
      headers: {
        ...headers,
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Content-Length": String(end - start + 1),
      },
    });
  }
  return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
    headers: { ...headers, "Content-Length": String(size) },
  });
}
