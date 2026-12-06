"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ExternalLink, Film, Images, Pencil, Plus, Trash2, X } from "lucide-react";
import { call } from "@/lib/client-api";
import { useT } from "./i18n";

type Lang = "de" | "en";
export type Picture = {
  id: number;
  /** the stored file name (its address: /media/<name>) */
  name: string;
  /** the name people see */
  title: string | null;
  kind: "image" | "video";
  mime: string;
  size: number;
  created_at: number;
  can_delete: boolean;
  /** saved texts of the page that show it: its own language and its versions */
  used_in: Lang[];
};

const LANG_NAME: Record<Lang, string> = { de: "German", en: "English" };
const size = (b: number) =>
  b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;

/** The description a picture gets in the text: its name without the extension, no brackets. */
export const pictureLabel = (title: string | null) => (title ?? "").replace(/\.[^.]+$/, "").replace(/[[\]]/g, "");
export const pictureMarkdown = (p: { kind: "image" | "video"; name: string; title: string | null }, fallback: string) =>
  `${p.kind === "video" ? "@" : "!"}[${pictureLabel(p.title) || fallback}](/media/${p.name})`;

/**
 * The pictures and videos of the page being edited — only this page's (its folder; every language
 * version of the page shares it). Insert one into the text, rename it, or delete it for good.
 */
export function PagePictures({
  folder,
  content,
  lang,
  refresh,
  confirm,
  onInsert,
  onRenamed,
  onDeleted,
  onError,
}: {
  folder: string;
  /** the text in the editor (to tell which pictures it shows) */
  content: string;
  /** the language of the text being edited */
  lang: Lang | null;
  /** changes after every upload: the list is loaded again */
  refresh: number;
  confirm: (o: { title: string; body?: ReactNode; confirmLabel: string; danger?: boolean }) => Promise<boolean>;
  onInsert: (p: Picture) => void;
  onRenamed: (p: Picture, oldTitle: string | null) => void;
  onDeleted: (p: Picture) => void;
  onError: (text: string) => void;
}) {
  const t = useT();
  const [list, setList] = useState<Picture[] | null>(null);
  const [editing, setEditing] = useState<{ id: number; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // folded while there's nothing in it; opens when pictures arrive, then it's the person's choice
  const [open, setOpen] = useState(false);
  const seen = useRef(0);

  const load = useCallback(async () => {
    const r = await call<{ files: Picture[] }>(`/api/media/folders/${folder}`, "GET");
    const files = r.ok ? r.data.files : [];
    if (files.length > seen.current) setOpen(true);
    seen.current = files.length;
    setList(files);
  }, [folder]);
  useEffect(() => {
    void load();
  }, [load, refresh]);

  const inText = (p: Picture) => content.includes(`/media/${p.name}`);
  const elsewhere = (p: Picture) => p.used_in.filter((l) => l !== lang);

  const rename = async () => {
    if (!editing || !list) return;
    const p = list.find((x) => x.id === editing.id);
    const value = editing.value.trim();
    if (!p || !value || value === p.title) {
      setEditing(null);
      return;
    }
    setBusy(true);
    const r = await call<{ title: string }>(`/api/media/folders/${folder}/${p.id}`, "PATCH", { name: value });
    setBusy(false);
    if (!r.ok) {
      onError(t(r.data.error ?? "Something went wrong."));
      return;
    }
    setEditing(null);
    setList(list.map((x) => (x.id === p.id ? { ...x, title: r.data.title } : x)));
    onRenamed({ ...p, title: r.data.title }, p.title);
  };

  const remove = async (p: Picture) => {
    const other = elsewhere(p);
    const ok = await confirm({
      title: t("Delete this picture for good?"),
      confirmLabel: t("Delete"),
      danger: true,
      body: (
        <>
          <strong>{p.title ?? p.name}</strong>
          {inText(p) && <p>{t("It is taken out of the text in the editor.")}</p>}
          {other.length > 0 && (
            <p>
              {t("The version in {langs} shows it too; there it will appear as missing until it is edited.", {
                langs: other.map((l) => t(LANG_NAME[l])).join(", "),
              })}
            </p>
          )}
          <p>
            {t(
              "The file is deleted from the disk and the database; older versions of the page will miss it. Only backups made before keep a copy.",
            )}
          </p>
        </>
      ),
    });
    if (!ok) return;
    setBusy(true);
    const r = await call(`/api/media/folders/${folder}/${p.id}`, "DELETE");
    setBusy(false);
    if (!r.ok) {
      onError(t(r.data.error ?? "Something went wrong."));
      return;
    }
    seen.current = Math.max(0, seen.current - 1);
    setList((l) => (l ?? []).filter((x) => x.id !== p.id));
    onDeleted(p);
  };

  return (
    <details className="page-pictures" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <Images size={16} aria-hidden />
        {t("Pictures and videos of this page")}
        {list && <span className="badge">{list.length}</span>}
      </summary>
      <p className="hint">
        {t(
          "They belong to this page and its language versions only. Upload with the toolbar, by pasting or by dragging them into the text; deleting the page for good deletes them too.",
        )}
      </p>
      {list === null ? (
        <p className="hint">{t("Loading…")}</p>
      ) : list.length === 0 ? (
        <p className="hint">{t("No pictures or videos yet.")}</p>
      ) : (
        <ul className="plain-list pp-list">
          {list.map((p) => (
            <li key={p.id} className="pp-item">
              <div className="file-cell">
                {p.kind === "image" ? (
                  <img src={`/media/${p.name}`} alt="" loading="lazy" />
                ) : (
                  <span className="thumb">
                    <Film size={20} aria-hidden />
                  </span>
                )}
                <span className="pp-name">
                  {editing?.id === p.id ? (
                    <span className="row pp-rename">
                      <input
                        className="input"
                        value={editing.value}
                        maxLength={120}
                        autoFocus
                        aria-label={t("New name")}
                        onChange={(e) => setEditing({ id: p.id, value: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void rename();
                          }
                          if (e.key === "Escape") setEditing(null);
                        }}
                      />
                      <button
                        type="button"
                        className="btn sm"
                        disabled={busy || !editing.value.trim()}
                        onClick={() => void rename()}
                        title={t("Save")}
                        aria-label={t("Save")}
                      >
                        <Check size={15} aria-hidden />
                      </button>
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={() => setEditing(null)}
                        title={t("Cancel")}
                        aria-label={t("Cancel")}
                      >
                        <X size={15} aria-hidden />
                      </button>
                    </span>
                  ) : (
                    <strong>{p.title ?? p.name}</strong>
                  )}
                  <span className="hint">
                    {size(p.size)}
                    {" · "}
                    {inText(p) ? t("in this text") : t("not in this text")}
                    {elsewhere(p).length > 0 &&
                      ` · ${t("also in {langs}", {
                        langs: elsewhere(p)
                          .map((l) => t(LANG_NAME[l]))
                          .join(", "),
                      })}`}
                  </span>
                </span>
              </div>
              <span className="row pp-actions">
                <button type="button" className="btn ghost sm" onClick={() => onInsert(p)} title={t("Insert")}>
                  <Plus size={15} aria-hidden />
                  {t("Insert")}
                </button>
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={busy}
                  onClick={() => setEditing({ id: p.id, value: p.title ?? "" })}
                  title={t("Rename")}
                  aria-label={t("Rename “{title}”", { title: p.title ?? p.name })}
                >
                  <Pencil size={15} aria-hidden />
                </button>
                <a
                  className="btn ghost sm"
                  href={`/media/${p.name}`}
                  target="_blank"
                  rel="noreferrer"
                  title={t("Open")}
                  aria-label={t("Open")}
                >
                  <ExternalLink size={15} aria-hidden />
                </a>
                <button
                  type="button"
                  className="btn danger sm"
                  disabled={busy || !p.can_delete}
                  onClick={() => void remove(p)}
                  title={p.can_delete ? t("Delete") : t("Only the uploader or an administrator can delete this file.")}
                  aria-label={t("Delete “{title}”", { title: p.title ?? p.name })}
                >
                  <Trash2 size={15} aria-hidden />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
