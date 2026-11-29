import { pagePdf, type PdfPage } from "./pdf";
import type { Lang } from "./i18n";
import { disposition } from "./download";

/** A page as a PDF download. */
export async function pdfResponse(page: PdfPage, opts: { lang: Lang; siteName: string; pageUrl: string }) {
  const pdf = await pagePdf(page, opts);
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": disposition(page.title, "pdf"),
      "Content-Length": String(pdf.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      // a PDF opened in the browser is a document of its own: no scripts, no plug-ins, no framing
      "Content-Security-Policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
    },
  });
}
