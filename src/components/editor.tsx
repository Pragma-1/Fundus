"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Bold,
  Code2,
  FileCode2,
  FileUp,
  Heading2,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Lightbulb,
  Quote,
  Save,
  Table2,
  Strikethrough,
  Film,
  Languages,
} from "lucide-react";
import { call } from "@/lib/client-api";
import { Notice } from "./ui";
import { useConfirm } from "./confirm";
import { useDate, useT } from "./i18n";
import { parseFrontMatter } from "@/lib/frontmatter";
import { PagePictures, pictureLabel, pictureMarkdown, type Picture } from "./page-pictures";

type Draft = {
  title: string;
  content: string;
  parentId: number | null;
  baseRev: number;
  savedAt: number;
  /** a new page's picture folder (its pictures are in there) */
  folder?: string;
};
/** Browser storage can be missing or throw (private mode, quota); drafts are a convenience, never required. */
const store = {
  get(k: string): Draft | null {
    try {
      const v = JSON.parse(localStorage.getItem(k) ?? "null");
      return v && typeof v.content === "string" && typeof v.title === "string" ? v : null;
    } catch {
      return null;
    }
  },
  set(k: string, v: Draft) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* full or blocked */
    }
  },
  del(k: string) {
    try {
      localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  },
};

type Parent = { id: number; title: string; depth: number };
type Props = {
  mode: "new" | "edit";
  slug?: string;
  /** the page's picture folder (a new page: the one it will take); all its languages share it */
  folder: string;
  initial: { title: string; content: string; parentId: number | null; rev: number };
  parents: Parent[];
  importMode?: boolean;
  /** the language the page is written in (the "Written in" field; not for a language version) */
  pageLang?: { value: Lang; taken: Lang[] };
  /** an existing page's languages, as tabs above the title: the original and each version */
  tabs?: { lang: Lang; original: boolean; exists: boolean; current: boolean; href: string }[];
  /** editing the page's version in this language (instead of the page itself) */
  version?: {
    lang: Lang;
    original: Lang;
    exists: boolean;
    /** whether DeepL may draft it: "no-key" (not set up), "private" (the page may not be sent) */
    deepl: "ok" | "no-key" | "private";
    canDelete: boolean;
    /** the original changed after this version was saved: its versions then and now */
    outdated: { from: number; to: number } | null;
    /** the original's title and text, to start from a copy */
    source: { title: string; content: string };
  };
};

type Lang = "de" | "en";
/** Language names, translated like any other text ("German" → "Deutsch"). */
const LANG_NAME: Record<Lang, string> = { de: "German", en: "English" };

export function Editor({
  mode,
  slug,
  folder: initialFolder,
  initial,
  parents,
  importMode = false,
  pageLang,
  tabs,
  version,
}: Props) {
  const t = useT();
  const [confirmDialog, confirm] = useConfirm();
  const [importing, setImporting] = useState(importMode);
  const [dropping, setDropping] = useState(false);
  const router = useRouter();
  const [title, setTitle] = useState(initial.title);
  const [content, setContent] = useState(initial.content);
  const [parentId, setParentId] = useState<number | null>(initial.parentId);
  const [comment, setComment] = useState("");
  const [html, setHtml] = useState("");
  const [pane, setPane] = useState<"write" | "preview">("write");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [folder, setFolder] = useState(initialFolder);
  const [picsKey, setPicsKey] = useState(0);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const mdInput = useRef<HTMLInputElement>(null);
  const date = useDate();
  const draftKey = `fundus:draft:${slug ?? "new"}${version ? `:${version.lang}` : ""}`;
  const [lang, setLang] = useState<Lang | null>(pageLang?.value ?? null);
  const [drafting, setDrafting] = useState(false);
  const [offer, setOffer] = useState<Draft | null>(null);
  const dirty =
    title !== initial.title ||
    content !== initial.content ||
    parentId !== initial.parentId ||
    (!!pageLang && lang !== pageLang.value);
  const langName = (l: Lang) => t(LANG_NAME[l]);
  const saved = useRef(false);

  // Live preview: debounced, rendered and sanitised on the server with the same pipeline as published pages.
  useEffect(() => {
    const ctl = new AbortController();
    const t = setTimeout(
      () =>
        void (async () => {
          try {
            const res = await fetch("/api/render", {
              method: "POST",
              credentials: "same-origin",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ content }),
              signal: ctl.signal,
            });
            if (res.ok) setHtml((await res.json()).html ?? "");
          } catch {
            /* aborted or offline */
          }
        })(),
      280,
    );
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [content]);

  // Drafts: offer a locally saved version on open, autosave while typing, forget it after saving.
  useEffect(() => {
    const d = store.get(draftKey);
    if (d && (d.content !== initial.content || d.title !== initial.title)) setOffer(d);
    else if (d) store.del(draftKey);
  }, [draftKey, initial.content, initial.title]);
  useEffect(() => {
    if (!dirty || saved.current || offer) return;
    const h = setTimeout(
      () =>
        store.set(draftKey, {
          title,
          content,
          parentId,
          baseRev: initial.rev,
          savedAt: Math.floor(Date.now() / 1000),
          ...(mode === "new" ? { folder } : {}),
        }),
      800,
    );
    return () => clearTimeout(h);
  }, [title, content, parentId, dirty, draftKey, initial.rev, offer, mode, folder]);

  /** An HTML file: the server turns it into Markdown (and stores the pictures inside it like uploads). */
  const openHtml = async (f: File) => {
    if (f.size > 25 * 1024 * 1024) {
      setError(t("This file is too large."));
      return;
    }
    if (
      content.trim() &&
      !(await confirm({
        title: t("Replace the text?"),
        body: t("Replace the current text with the content of {name}?", { name: f.name }),
        confirmLabel: t("Replace"),
      }))
    )
      return;
    setError(null);
    setNote(null);
    setUploading(f.name);
    let r: { ok: boolean; data: { title?: string | null; content?: string; warnings?: string[]; error?: string } };
    try {
      const res = await fetch(`/api/import/html?folder=${folder}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "text/html" },
        body: f,
      });
      r = { ok: res.ok, data: await res.json().catch(() => ({})) };
    } catch {
      r = { ok: false, data: { error: "Can’t reach the server. Check your connection." } };
    } finally {
      setUploading(null);
    }
    if (!r.ok || typeof r.data.content !== "string") {
      setError(t(r.data.error ?? "Something went wrong."));
      return;
    }
    setContent(r.data.content);
    setPicsKey((k) => k + 1);
    const newTitle = (r.data.title ?? f.name.replace(/\.html?$/i, "")).trim().slice(0, 120);
    if (!title.trim() || importing) setTitle(newTitle);
    if (r.data.warnings?.length) setNote(r.data.warnings.join(" "));
    setImporting(false);
  };

  const openMarkdown = async (f: File) => {
    if (/\.html?$/i.test(f.name) || f.type === "text/html") return openHtml(f);
    if (f.size > 512 * 1024) {
      setError(t("This page is too large."));
      return;
    }
    const text = await f.text();
    if (text.includes("\u0000")) {
      setError(t("This isn’t a text file."));
      return;
    }
    const fm = parseFrontMatter(text);
    if (
      content.trim() &&
      !(await confirm({
        title: t("Replace the text?"),
        body: t("Replace the current text with the content of {name}?", { name: f.name }),
        confirmLabel: t("Replace"),
      }))
    )
      return;
    const heading = /^#[ \t]+(\S.*)$/m.exec(fm.body)?.[1];
    const newTitle = (fm.title ?? heading ?? f.name.replace(/\.(md|markdown|txt)$/i, "")).trim().slice(0, 120);
    // A leading "# Title" that only repeats the page title is dropped, the page shows its title anyway.
    const body =
      heading && newTitle === heading.trim() && /^\s*#[ \t]+\S/.test(fm.body)
        ? fm.body.replace(/^\s*#[ \t]+\S[^\n]*\n*/, "")
        : fm.body;
    setContent(body);
    if (!title.trim() || importing) setTitle(newTitle);
    setImporting(false);
  };

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty && !saved.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const edit = (fn: (sel: string, before: string, after: string) => { text: string; select?: [number, number] }) => {
    const el = area.current;
    if (!el) return;
    const { selectionStart: s, selectionEnd: e } = el;
    const r = fn(content.slice(s, e), content.slice(0, s), content.slice(e));
    const next = content.slice(0, s) + r.text + content.slice(e);
    setContent(next);
    requestAnimationFrame(() => {
      el.focus();
      const [a, b] = r.select ?? [s + r.text.length, s + r.text.length];
      el.setSelectionRange(s + a, s + b);
    });
  };
  const wrap = (l: string, r = l, ph = t("text")) =>
    edit((sel) => ({ text: l + (sel || ph) + r, select: [l.length, l.length + (sel || ph).length] }));
  const prefix = (p: string, ph = t("Item")) =>
    edit((sel, before) => {
      const nl = before.length === 0 || before.endsWith("\n") ? "" : "\n";
      const body = (sel || ph)
        .split("\n")
        .map((ln) => p + ln)
        .join("\n");
      return { text: nl + body, select: [nl.length, nl.length + body.length] };
    });
  const block = (text: string) =>
    edit((_s, before) => ({
      text: (before.length === 0 || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n") + text + "\n",
    }));

  // Uploads go into this page's folder: the file goes up as the raw request body; the server
  // decides the type from its bytes.
  const upload = async (files: FileList | File[]) => {
    for (const f of Array.from(files)) {
      setUploading(f.name);
      setError(null);
      try {
        const res = await fetch(`/api/media/folders/${folder}?name=${encodeURIComponent(f.name.slice(0, 120))}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/octet-stream" },
          body: f,
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(t(d.error ?? "Upload failed."));
          break;
        }
        block(pictureMarkdown(d, d.kind === "video" ? t("Video") : t("Image")));
        setPicsKey((k) => k + 1);
      } catch {
        setError(t("Can’t reach the server. Check your connection."));
        break;
      }
    }
    setUploading(null);
    setPicsKey((k) => k + 1);
  };

  /** A picture of this page got another name: where the text describes it by its old name, the new one. */
  const renamedPicture = (p: Picture, oldTitle: string | null) => {
    const from = pictureLabel(oldTitle);
    const to = pictureLabel(p.title);
    if (!from || !to || from === to) return;
    const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    setContent((c) =>
      c.replace(
        new RegExp(`([!@])\\[${esc(from)}\\]\\(/media/${esc(p.name)}\\)`, "g"),
        (_m, mark: string) => `${mark}[${to}](/media/${p.name})`,
      ),
    );
  };
  /** A picture of this page was deleted: out of the text (a line of its own goes entirely). */
  const deletedPicture = (p: Picture) => {
    const ref = `[!@]\\[(?:\\\\.|[^\\]\\\\])*\\]\\(/media/${p.name.replace(/[.]/g, "\\.")}\\)`;
    setContent((c) =>
      c.replace(new RegExp(`^[ \\t]*${ref}[ \\t]*(?:\\r?\\n|$)`, "gm"), "").replace(new RegExp(ref, "g"), ""),
    );
  };
  const insertVideoLink = () => {
    const url = (videoUrl ?? "").trim();
    if (!/^https?:\/\/\S+$/.test(url)) {
      setError(t("Enter a full link starting with https://"));
      return;
    }
    block(`@[${t("Video")}](${url})`);
    setVideoUrl(null);
  };

  const save = useCallback(async () => {
    setBusy(true);
    setError(null);
    const body = {
      title,
      content,
      parentId,
      comment: comment.trim() || undefined,
      ...(pageLang && lang ? { lang } : {}),
      ...(mode === "new" ? { folder } : {}),
    };
    const r = version
      ? await call<{ slug: string }>(`/api/pages/${slug}/translations/${version.lang}`, "PUT", {
          title,
          content,
          expectedRev: initial.rev,
          comment: comment.trim() || undefined,
        })
      : mode === "new"
        ? await call<{ slug: string }>("/api/pages", "POST", body)
        : await call<{ slug: string }>(`/api/pages/${slug}`, "PUT", { ...body, expectedRev: initial.rev });
    setBusy(false);
    if (!r.ok) {
      setError(t(r.data.error ?? "Couldn’t save."));
      return;
    }
    saved.current = true;
    store.del(draftKey);
    // back to the page, in the reader's language (they chose it; a version in another language is
    // seen by readers of that language)
    router.push(`/w/${r.data.slug ?? slug}`);
    router.refresh();
  }, [
    title,
    content,
    parentId,
    comment,
    mode,
    slug,
    initial.rev,
    router,
    version,
    pageLang,
    lang,
    t,
    draftKey,
    folder,
  ]);

  /** Replaces title and text, asking first when there is something to lose. */
  const replaceText = async (next: { title: string; content: string }, ask: { title: string; body: string }) => {
    if ((title.trim() || content.trim()) && (title !== next.title || content !== next.content))
      if (!(await confirm({ ...ask, confirmLabel: t("Replace") }))) return false;
    setTitle(next.title);
    setContent(next.content);
    return true;
  };

  /** Puts DeepL's draft of this version into the editor (nothing is saved). */
  const draftWithDeepl = async () => {
    if (!version) return;
    setDrafting(true);
    setError(null);
    setNote(null);
    const r = await call<{ title: string; content: string; untranslated: number }>(
      `/api/pages/${slug}/translations/${version.lang}/deepl`,
      "POST",
    );
    setDrafting(false);
    if (!r.ok) {
      setError(t(r.data.error ?? "Something went wrong."));
      return;
    }
    const ok = await replaceText(r.data, {
      title: t("Replace the text with DeepL’s draft?"),
      body: t("The title and the text in the editor are replaced. Nothing is saved until you save."),
    });
    if (!ok) return;
    setNote(
      [
        t("DeepL’s draft is in the editor. Check it before you save."),
        r.data.untranslated === 1
          ? t("One passage stayed in the original: it couldn’t be translated safely.")
          : r.data.untranslated > 1
            ? t("{n} passages stayed in the original: they couldn’t be translated safely.", { n: r.data.untranslated })
            : "",
      ]
        .filter(Boolean)
        .join(" "),
    );
  };

  /** Deletes this language version with its history; the original stays. */
  const deleteVersion = async () => {
    if (!version) return;
    if (
      !(await confirm({
        title: t("Delete the version in {lang}?", { lang: langName(version.lang) }),
        body: t("This version and its history are deleted for good. The page itself stays as it is."),
        confirmLabel: t("Delete"),
        danger: true,
      }))
    )
      return;
    const r = await call(`/api/pages/${slug}/translations/${version.lang}`, "DELETE");
    if (!r.ok) {
      setError(t(r.data.error ?? "Something went wrong."));
      return;
    }
    saved.current = true;
    store.del(draftKey);
    router.push(`/w/${slug}`);
    router.refresh();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save]);

  const tools: ([string, typeof Bold, () => void] | "sep")[] = [
    [t("Bold"), Bold, () => wrap("**")],
    [t("Italic"), Italic, () => wrap("*")],
    [t("Strikethrough"), Strikethrough, () => wrap("~~")],
    "sep",
    [t("Heading"), Heading2, () => prefix("## ", t("Heading"))],
    [t("Quote"), Quote, () => prefix("> ", t("Quote"))],
    "sep",
    [t("Bulleted list"), List, () => prefix("- ")],
    [t("Numbered list"), ListOrdered, () => prefix("1. ")],
    [t("Task list"), ListChecks, () => prefix("- [ ] ", t("Task"))],
    "sep",
    [t("Inline code"), Code2, () => wrap("`", "`", "code")],
    [t("Code block"), FileCode2, () => block("```js\ncode\n```")],
    [
      t("Link"),
      Link2,
      () =>
        edit((sel) => {
          const txt = sel || t("text");
          return { text: `[${txt}](https://)`, select: [txt.length + 3, txt.length + 11] };
        }),
    ],
    [
      t("Table"),
      Table2,
      () => block(`| ${t("Column")} | ${t("Column")} |\n|--------|--------|\n| ${t("Cell")} | ${t("Cell")} |`),
    ],
    [t("Callout"), Lightbulb, () => block(`::: tip ${t("Title")}\n${t("Text")}\n:::`)],
    "sep",
    [t("Upload image or video"), ImagePlus, () => fileInput.current?.click()],
    [t("Embed a video link (YouTube, Vimeo, …)"), Film, () => setVideoUrl("")],
    [t("Open a Markdown or HTML file"), FileUp, () => mdInput.current?.click()],
  ];

  return (
    <div>
      <h1 style={{ marginTop: 0 }}>
        {version
          ? version.exists
            ? t("Edit the version in {lang}", { lang: langName(version.lang) })
            : t("New version in {lang}", { lang: langName(version.lang) })
          : mode === "new"
            ? t("New page")
            : t("Edit page")}
      </h1>
      {tabs && tabs.length > 1 && (
        <nav className="lang-tabs" aria-label={t("Languages of this page")}>
          {tabs.map((x) => (
            // a full page load: the browser asks first when there are unsaved changes
            <a
              key={x.lang}
              href={x.href}
              aria-current={x.current ? "page" : undefined}
              className={x.exists ? "" : "new"}
            >
              {x.exists ? langName(x.lang) : t("+ {lang}", { lang: langName(x.lang) })}
              {x.original && <span className="hint"> · {t("original")}</span>}
            </a>
          ))}
        </nav>
      )}
      {version?.exists && (version.deepl === "ok" || version.canDelete) && (
        <div className="row version-actions">
          {version.deepl === "ok" && (
            <button type="button" className="btn ghost sm" disabled={drafting} onClick={() => void draftWithDeepl()}>
              <Languages size={15} aria-hidden />
              {drafting ? t("DeepL is translating…") : t("Draft with DeepL")}
            </button>
          )}
          {version.canDelete && (
            <button type="button" className="btn danger sm" onClick={() => void deleteVersion()}>
              {t("Delete the version in {lang}", { lang: langName(version.lang) })}
            </button>
          )}
        </div>
      )}
      {version && !version.exists && (
        <div className="notice version-start">
          <div>
            {t(
              "This page has no version in {lang} yet. Write it here, start from a copy of the original, or let DeepL draft it. Nothing is saved until you save.",
              { lang: langName(version.lang) },
            )}
            <span className="row" style={{ marginTop: ".5rem" }}>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() =>
                  void replaceText(version.source, {
                    title: t("Replace the text with the original?"),
                    body: t("The title and the text in the editor are replaced. Nothing is saved until you save."),
                  })
                }
              >
                {t("Copy the original")}
              </button>
              {version.deepl === "ok" && (
                <button type="button" className="btn sm" disabled={drafting} onClick={() => void draftWithDeepl()}>
                  <Languages size={15} aria-hidden />
                  {drafting ? t("DeepL is translating…") : t("Draft with DeepL")}
                </button>
              )}
            </span>
            {version.deepl === "private" && (
              <span className="hint">
                {t("This page is too private to be sent to DeepL: write this version by hand.")}
              </span>
            )}
          </div>
        </div>
      )}
      {version?.outdated && (
        <Notice>
          {t("The original was changed after this version was last saved.")}{" "}
          <a
            href={`/w/${slug}/history?from=${version.outdated.from}&to=${version.outdated.to}`}
            target="_blank"
            rel="noopener"
          >
            {t("Show what changed")}
          </a>
        </Notice>
      )}
      {confirmDialog}
      {error && <Notice kind="error">{error}</Notice>}
      {note && <Notice>{note}</Notice>}
      {mode === "new" && importing && (
        <div
          className={`import-drop${dropping ? " over" : ""}`}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("Files")) {
              e.preventDefault();
              setDropping(true);
            }
          }}
          onDragLeave={() => setDropping(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDropping(false);
            const f = e.dataTransfer.files[0];
            if (f) void openMarkdown(f);
          }}
        >
          <FileUp size={28} aria-hidden />
          <div>
            <strong>{t("Import a Markdown or HTML file")}</strong>
            <p className="hint">
              {t(
                "Choose or drop a .md or .html file. Its title (front matter or first heading) and text are filled in below — HTML as Markdown, with the pictures inside it; nothing is saved until you press “Save page”.",
              )}
            </p>
          </div>
          <div className="row">
            <button type="button" className="btn ghost sm" onClick={() => setImporting(false)}>
              {t("Start empty instead")}
            </button>
            <button type="button" className="btn sm" onClick={() => mdInput.current?.click()} autoFocus>
              <FileUp size={16} aria-hidden />
              {t("Choose file")}
            </button>
          </div>
        </div>
      )}
      {offer && (
        <div className="notice draft-offer">
          <div>
            {t("There is an unsaved draft from {date} in this browser.", { date: date(offer.savedAt) })}
            {offer.baseRev !== initial.rev && <> {t("It is based on an older version of the page.")}</>}
            <span className="row" style={{ marginTop: ".5rem" }}>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => {
                  store.del(draftKey);
                  setOffer(null);
                }}
              >
                {t("Discard")}
              </button>
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  setTitle(offer.title);
                  setContent(offer.content);
                  setParentId(offer.parentId);
                  // a new page's draft brings its picture folder back (the pictures are in there)
                  if (mode === "new" && offer.folder && /^[0-9a-f]{32}$/.test(offer.folder)) setFolder(offer.folder);
                  setOffer(null);
                }}
              >
                {t("Restore draft")}
              </button>
            </span>
          </div>
        </div>
      )}
      <div className={`editor-top f${1 + (pageLang ? 1 : 0) + (version ? 0 : 1)}`}>
        <div className="field">
          <label htmlFor="title">{t("Title")}</label>
          <input
            id="title"
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={120}
            required
            autoFocus={mode === "new" && !importing}
          />
        </div>
        {pageLang && (
          <div className="field">
            <label htmlFor="page-lang">{t("Written in")}</label>
            <select
              id="page-lang"
              className="input"
              value={lang ?? pageLang.value}
              onChange={(e) => setLang(e.target.value as Lang)}
            >
              {(["de", "en"] as const).map((l) => (
                <option key={l} value={l} disabled={pageLang.taken.includes(l)}>
                  {langName(l)}
                  {pageLang.taken.includes(l) ? ` (${t("has a version")})` : ""}
                </option>
              ))}
            </select>
          </div>
        )}
        {!version && (
          <div className="field">
            <label htmlFor="parent">{t("Chapter")}</label>
            <select
              id="parent"
              className="input"
              value={parentId ?? ""}
              onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">{t("Top level")}</option>
              {parents.map((p) => (
                <option key={p.id} value={p.id}>
                  {" ".repeat(p.depth)}
                  {p.title}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <div className="tabs" role="tablist" aria-label={t("Editor view")}>
        <button
          type="button"
          role="tab"
          aria-selected={pane === "write"}
          className={`btn sm ${pane === "write" ? "" : "ghost"}`}
          onClick={() => setPane("write")}
        >
          {t("Write")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={pane === "preview"}
          className={`btn sm ${pane === "preview" ? "" : "ghost"}`}
          onClick={() => setPane("preview")}
        >
          {t("Preview")}
        </button>
      </div>
      <div className="split">
        <div data-pane="write" data-hidden={pane !== "write"}>
          <div className="toolbar" role="toolbar" aria-label={t("Formatting")}>
            {tools.map((t, i) =>
              t === "sep" ? (
                <span className="sep" key={i} />
              ) : (
                <button type="button" key={t[0]} title={t[0]} aria-label={t[0]} onClick={t[2]}>
                  {(() => {
                    const I = t[1];
                    return <I size={17} aria-hidden />;
                  })()}
                </button>
              ),
            )}
          </div>
          <label className="sr-only" htmlFor="content">
            {t("Page content in Markdown")}
          </label>
          <input
            ref={mdInput}
            type="file"
            hidden
            accept=".md,.markdown,.txt,.html,.htm,text/markdown,text/plain,text/html"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void openMarkdown(f);
              e.target.value = "";
            }}
          />
          <input
            ref={fileInput}
            type="file"
            hidden
            multiple
            accept="image/png,image/jpeg,image/gif,image/webp,video/mp4,video/webm,video/ogg,video/quicktime"
            onChange={(e) => {
              if (e.target.files?.length) void upload(e.target.files);
              e.target.value = "";
            }}
          />
          {videoUrl !== null && (
            <div className="inline-form">
              <label htmlFor="vurl">{t("Video link")}</label>
              <input
                id="vurl"
                className="input"
                type="url"
                placeholder="https://www.youtube.com/watch?v=…"
                value={videoUrl}
                autoFocus
                onChange={(e) => setVideoUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    insertVideoLink();
                  }
                  if (e.key === "Escape") setVideoUrl(null);
                }}
              />
              <button type="button" className="btn ghost sm" onClick={() => setVideoUrl(null)}>
                {t("Cancel")}
              </button>
              <button type="button" className="btn sm" onClick={insertVideoLink}>
                {t("Insert")}
              </button>
              <span className="hint">
                {t("YouTube and Vimeo are embedded with a click-to-load player; other links become a link card.")}
              </span>
            </div>
          )}
          {uploading && (
            <p className="hint upload-note" role="status">
              {t("Uploading {name}…", { name: uploading })}
            </p>
          )}
          <textarea
            id="content"
            ref={area}
            className="input"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            spellCheck
            maxLength={500000}
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault();
                void upload(e.clipboardData.files);
              }
            }}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes("Files")) e.preventDefault();
            }}
            onDrop={(e) => {
              if (e.dataTransfer.files.length) {
                e.preventDefault();
                void upload(e.dataTransfer.files);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Tab" && !e.shiftKey) {
                e.preventDefault();
                edit((sel) => ({
                  text: sel
                    ? sel
                        .split("\n")
                        .map((l) => "  " + l)
                        .join("\n")
                    : "  ",
                }));
              }
            }}
          />
        </div>
        <div data-pane="preview" data-hidden={pane !== "preview"}>
          <div
            className="preview md"
            aria-live="polite"
            dangerouslySetInnerHTML={{ __html: html || `<p><em>${t("Nothing to preview yet.")}</em></p>` }}
          />
        </div>
      </div>
      <PagePictures
        folder={folder}
        content={content}
        lang={version ? version.lang : (lang ?? pageLang?.value ?? null)}
        refresh={picsKey}
        confirm={confirm}
        onInsert={(p) => {
          setPane("write");
          block(pictureMarkdown(p, p.kind === "video" ? t("Video") : t("Image")));
        }}
        onRenamed={renamedPicture}
        onDeleted={deletedPicture}
        onError={setError}
      />
      <div className="editor-bar">
        <span className="hint">{dirty ? t("Unsaved changes · Ctrl/⌘+S to save") : t("No changes yet")}</span>
        <div className="row editor-save">
          <input
            className="input edit-summary"
            value={comment}
            onChange={(e) => setComment(e.target.value.replace(/[\r\n\t]/g, " "))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !busy && title.trim()) {
                e.preventDefault();
                void save();
              }
            }}
            maxLength={200}
            placeholder={t("What did you change? (optional)")}
            aria-label={t("Summary of the change")}
          />
          <button type="button" className="btn ghost" onClick={() => router.back()}>
            {t("Cancel")}
          </button>
          <button type="button" className="btn" disabled={busy || !title.trim()} onClick={() => void save()}>
            <Save size={16} aria-hidden />
            {busy ? t("Saving…") : version ? t("Save version") : t("Save page")}
          </button>
        </div>
      </div>
    </div>
  );
}
