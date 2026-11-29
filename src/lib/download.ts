/** A file download response. The name is ASCII-only, so no header injection is possible. */
export function download(body: string, filename: string, type: string): Response {
  const safe = filename.replace(/[^A-Za-z0-9._-]/g, "_");
  return new Response(body, {
    headers: {
      "Content-Type": `${type}; charset=utf-8`,
      "Content-Disposition": `attachment; filename="${safe}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
export const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");

/** "Größe & Maße" → `filename="Grosse-Masse.pdf"; filename*=UTF-8''Gr%C3%B6%C3%9Fe…` (RFC 6266/5987). */
export function disposition(title: string, ext: "pdf" | "html"): string {
  const clean =
    title
      .replace(/[\u0000-\u001f\u007f"\\/:*?<>|]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120) || "page";
  const ascii =
    clean
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/ß/g, "ss")
      .replace(/[^\x20-\x7e]/g, "")
      .replace(/[^A-Za-z0-9._ -]/g, "")
      .trim()
      .replace(/ /g, "-") || "page";
  return `attachment; filename="${ascii}.${ext}"; filename*=UTF-8''${encodeURIComponent(`${clean}.${ext}`)}`;
}
