"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, Download, Trash2, RotateCcw } from "lucide-react";
import { call } from "@/lib/client-api";
import { useT } from "./i18n";
import { useConfirm } from "./confirm";

export function DeleteButton({ slug, title }: { slug: string; title: string }) {
  const t = useT();
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  const [dialog, confirm] = useConfirm();
  return (
    <>
      {dialog}
      <button
        type="button"
        className="btn danger sm"
        onClick={async () => {
          if (
            !(await confirm({
              title: t("Move page to the trash?"),
              body: t(
                "“{title}” and its whole history go to the trash, where editors can restore it for 30 days. Pages inside it move to the top level until then.",
                { title },
              ),
              confirmLabel: t("Move to trash"),
              danger: true,
            }))
          )
            return;
          const r = await call(`/api/pages/${slug}`, "DELETE");
          if (r.ok) {
            router.push("/");
            router.refresh();
          } else setErr(t(r.data.error ?? "Couldn’t delete."));
        }}
      >
        <Trash2 size={15} aria-hidden />
        {t("Delete")}
      </button>
      {err && (
        <span className="error-text" role="alert">
          {err}
        </span>
      )}
    </>
  );
}

/**
 * Puts version `rev` back as a new version on top — on the server, so nothing has to round-trip
 * through the browser and the history records which version it came from.
 */
export function RestoreVersionButton({
  slug,
  rev,
  currentRev,
  compact,
  lang,
}: {
  slug: string;
  rev: number;
  currentRev: number;
  compact?: boolean;
  /** a language version's history (instead of the page's) */
  lang?: "de" | "en";
}) {
  const t = useT();
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, confirm] = useConfirm();
  const label = t("Restore version {n}", { n: rev });
  return (
    <>
      {dialog}
      <button
        type="button"
        className={compact ? "icon-btn plain" : "btn sm"}
        title={compact ? label : undefined}
        aria-label={compact ? label : undefined}
        disabled={busy}
        onClick={async () => {
          if (
            !(await confirm({
              title: t("Restore version {n}?", { n: rev }),
              body: t(
                "Title and text of version {n} become the current version {m}. Nothing is lost: the version you replace stays in the history and can be restored the same way.",
                { n: rev, m: currentRev + 1 },
              ),
              confirmLabel: t("Restore"),
            }))
          )
            return;
          setBusy(true);
          const r = await call<{ slug: string }>(`/api/pages/${slug}/restore`, "POST", {
            rev,
            expectedRev: currentRev,
            ...(lang ? { lang } : {}),
          });
          setBusy(false);
          if (r.ok) {
            router.push(lang ? `/w/${slug}/history?lang=${lang}` : `/w/${slug}`);
            router.refresh();
          } else setErr(t(r.data.error ?? "Couldn’t restore."));
        }}
      >
        <RotateCcw size={15} aria-hidden />
        {!compact && t("Restore this version")}
      </button>
      {err && (
        <span className="error-text" role="alert">
          {err}
        </span>
      )}
    </>
  );
}

/**
 * "Download" with the formats as a small menu: Markdown (signed-in readers), HTML and PDF.
 * Plain links (download attribute), so it works the same with keyboard, middle click or a screen reader.
 */
export function DownloadMenu({ items }: { items: { href: string; label: string; hint: string }[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // the list opens towards the side with room (a button on the right edge opens leftwards)
  const [side, setSide] = useState<"left" | "right">("right");
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return (
    <div className="dl-menu" ref={box}>
      <button
        ref={btn}
        type="button"
        className="btn ghost sm"
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => {
          const r = btn.current?.getBoundingClientRect();
          if (r) setSide(r.right - 256 < 8 ? "left" : "right");
          setOpen((o) => !o);
        }}
      >
        <Download size={15} aria-hidden />
        {t("Download")}
        <ChevronDown size={14} aria-hidden />
      </button>
      {open && (
        <ul className={`dl-list ${side}`}>
          {items.map((i) => (
            <li key={i.href}>
              <a href={i.href} download onClick={() => setOpen(false)}>
                <strong>{i.label}</strong>
                <span>{i.hint}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
