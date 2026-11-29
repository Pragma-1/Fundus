"use client";
import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CornerDownLeft, FileText, Search } from "lucide-react";
import type { Segment } from "@/lib/search";
import { Segments } from "./segments";
import { useT } from "./i18n";

type Hit = { slug: string; title: Segment[]; snippet: Segment[] };
const MAX = 200;
const OPEN = "fundus:search";

const openSearch = (e?: { preventDefault(): void; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean }) => {
  // a click with a modifier still opens the results page in a new tab, as links do
  if (e && (e.metaKey || e.ctrlKey || e.shiftKey)) return;
  e?.preventDefault();
  window.dispatchEvent(new Event(OPEN));
};

/**
 * The search box in the sidebar: looks like a field, opens the search dialog. Without JavaScript
 * it is a link to the results page.
 */
export function SearchTrigger() {
  const t = useT();
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)), []);
  return (
    <a href="/search" className="search-trigger" onClick={openSearch} aria-label={t("Search the wiki")}>
      <Search size={16} aria-hidden />
      <span>{t("Search")}</span>
      <span className="keys" aria-hidden>
        <kbd>{mac ? "⌘" : "Ctrl"}</kbd>
        <kbd>K</kbd>
      </span>
    </a>
  );
}

/** A button that opens the search (home page). */
export function SearchButton() {
  const t = useT();
  return (
    <a href="/search" className="btn ghost" onClick={openSearch}>
      <Search size={16} aria-hidden />
      {t("Search")}
    </a>
  );
}

/** Narrow screens' bar and the folded sidebar: just the magnifier. */
export function SearchIconButton() {
  const t = useT();
  return (
    <a href="/search" className="icon-btn" onClick={openSearch} aria-label={t("Search the wiki")} title={t("Search")}>
      <Search size={18} aria-hidden />
    </a>
  );
}

/**
 * The search dialog: matches appear while typing; ↑/↓ and Enter open one, Enter on its own shows
 * every match on /search. Ctrl/⌘+K or "/" opens it from anywhere. A native <dialog>: it keeps the
 * focus inside while open and gives it back when closed.
 */
export function SearchDialog() {
  const t = useT();
  const router = useRouter();
  const id = useId();
  const dlg = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [total, setTotal] = useState(0);
  const [sel, setSel] = useState(-1);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const show = () => {
      const d = dlg.current;
      if (!d || d.open) return;
      d.showModal();
      input.current?.focus();
      input.current?.select();
    };
    const onKey = (e: KeyboardEvent) => {
      const typing =
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if (((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") || (e.key === "/" && !typing)) {
        if (document.querySelector("dialog[open]:not(.search-dlg)")) return; // another dialog is up
        e.preventDefault();
        show();
      }
    };
    window.addEventListener(OPEN, show);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(OPEN, show);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    if (!q.trim()) {
      setHits(null);
      setTotal(0);
      setBusy(false);
      return;
    }
    const ctl = new AbortController();
    setBusy(true);
    const h = setTimeout(
      () =>
        void (async () => {
          try {
            const r = await fetch(`/api/search?q=${encodeURIComponent(q)}`, {
              credentials: "same-origin",
              signal: ctl.signal,
            });
            if (r.ok) {
              const j = (await r.json()) as { hits: Hit[]; total: number };
              setHits(Array.isArray(j.hits) ? j.hits : []);
              setTotal(Number(j.total) || 0);
              setSel(j.hits?.length ? 0 : -1);
            }
          } catch {
            /* aborted or offline */
          } finally {
            if (!ctl.signal.aborted) setBusy(false);
          }
        })(),
      150,
    );
    return () => {
      clearTimeout(h);
      ctl.abort();
    };
  }, [q]);

  // the chosen match stays in view while moving through a long list with the keyboard
  useEffect(() => {
    if (sel >= 0) document.getElementById(`${id}-o${sel}`)?.scrollIntoView({ block: "nearest" });
  }, [sel, id]);

  const close = () => dlg.current?.close();
  const go = (href: string) => {
    close();
    router.push(href);
  };
  const showAll = () => {
    if (q.trim()) go(`/search?q=${encodeURIComponent(q)}`);
  };
  const list = hits ?? [];
  const has = q.trim().length > 0;

  return (
    <dialog
      ref={dlg}
      className="search-dlg"
      aria-label={t("Search the wiki")}
      onClick={(e) => e.target === dlg.current && close()}
    >
      <form
        role="search"
        action="/search"
        method="get"
        onSubmit={(e) => {
          e.preventDefault();
          if (sel >= 0 && list[sel]) go(`/w/${list[sel].slug}`);
          else showAll();
        }}
      >
        <div className="sd-input">
          <Search size={18} aria-hidden />
          <label className="sr-only" htmlFor={`${id}-q`}>
            {t("Search the wiki")}
          </label>
          <input
            ref={input}
            id={`${id}-q`}
            name="q"
            type="search"
            placeholder={t("Search pages")}
            maxLength={MAX}
            autoComplete="off"
            spellCheck={false}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            role="combobox"
            aria-expanded={has}
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={has && sel >= 0 && list[sel] ? `${id}-o${sel}` : undefined}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSel((s) => Math.min(s + 1, list.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSel((s) => Math.max(s - 1, -1));
              } else if (e.key === "Escape") {
                // a search field would only clear itself on the first Escape: close at once
                e.preventDefault();
                close();
              }
            }}
          />
          <button type="button" className="sd-esc" onClick={close} aria-label={t("Close")}>
            Esc
          </button>
        </div>
        {has && (
          <ul id={`${id}-list`} role="listbox" className="sd-list" aria-label={t("Matches")}>
            {list.map((h, i) => (
              <li
                key={h.slug}
                id={`${id}-o${i}`}
                role="option"
                aria-selected={i === sel}
                onMouseMove={() => sel !== i && setSel(i)}
                onClick={() => go(`/w/${h.slug}`)}
              >
                <FileText size={16} aria-hidden />
                <span>
                  <strong>
                    <Segments segs={h.title} />
                  </strong>
                  <span className="hint">
                    <Segments segs={h.snippet} />
                  </span>
                </span>
              </li>
            ))}
            {hits !== null && list.length === 0 && !busy && (
              <li className="sd-empty" aria-disabled="true">
                {t("No page matches “{q}”.", { q })}
              </li>
            )}
            {hits === null && busy && (
              <li className="sd-empty" aria-disabled="true">
                {t("Searching …")}
              </li>
            )}
          </ul>
        )}
        {has && (
          <button type="button" className="sd-all" onClick={showAll}>
            <CornerDownLeft size={15} aria-hidden />
            {total > list.length ? t("Show all {n} matches", { n: total }) : t("Show results page")}
          </button>
        )}
      </form>
    </dialog>
  );
}
