"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Languages, LogOut, Moon, PanelLeft, RefreshCw, Sun, X } from "lucide-react";
import { call } from "@/lib/client-api";
import { useLang, useT } from "./i18n";
import { msg } from "@/lib/msg";

const setCookie = (k: string, v: string) => {
  document.cookie = `${k}=${v}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
};

/** Narrow screens: the sidebar is a drawer, opened from the bar at the top. */
function SidebarTrigger() {
  const t = useT();
  return (
    <button
      type="button"
      className="icon-btn"
      aria-controls="sidebar"
      aria-label={t("Open navigation")}
      title={t("Open navigation")}
      onClick={() => window.dispatchEvent(new Event("fundus:nav"))}
    >
      <PanelLeft size={18} aria-hidden />
    </button>
  );
}

/**
 * The frame of every page: the sidebar (a column on wide screens, which can be folded away, a
 * drawer on narrow ones), the bar on top of narrow screens, and the content. Folding is kept in a
 * cookie, so the next page is drawn folded right away.
 */
export function Layout({
  brand,
  nav,
  sidebar,
  floating,
  collapsed: initiallyCollapsed = false,
  hasSidebar = true,
  children,
}: {
  /** logo and name: in the sidebar head and the narrow screens' bar */
  brand: ReactNode;
  /** more buttons for the narrow screens' bar (search) */
  nav?: ReactNode;
  sidebar: ReactNode;
  /** shown while the sidebar is folded away (search) */
  floating?: ReactNode;
  collapsed?: boolean;
  hasSidebar?: boolean;
  children: ReactNode;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);
  const path = usePathname();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => setOpen(false), [path]);
  // the current page stays in view in a long tree (only the sidebar scrolls, never the page)
  useEffect(() => {
    const box = panel.current?.querySelector<HTMLElement>(".sidebar-scroll");
    const cur = box?.querySelector<HTMLElement>("a[aria-current='page']");
    if (!box || !cur) return;
    const b = box.getBoundingClientRect();
    const c = cur.getBoundingClientRect();
    if (c.top < b.top + 8 || c.bottom > b.bottom - 8) box.scrollTop += c.top - b.top - b.height / 2 + c.height / 2;
  }, [path]);
  useEffect(() => {
    const o = () => setOpen(true);
    window.addEventListener("fundus:nav", o);
    return () => window.removeEventListener("fundus:nav", o);
  }, []);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    // the drawer takes the focus, and gives it back to the button that opened it
    const back = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLElement>("a[aria-current='page'], a, button")?.focus();
    return () => {
      window.removeEventListener("keydown", onKey);
      if (back?.isConnected) back.focus();
    };
  }, [open]);
  const fold = (v: boolean) => {
    setCollapsed(v);
    setCookie("sidebar", v ? "folded" : "open");
  };
  return (
    <div className="layout" data-collapsed={hasSidebar && collapsed} data-sidebar={hasSidebar}>
      <header className="nav">
        {brand}
        <div className="nav-actions">
          {nav}
          {hasSidebar && <SidebarTrigger />}
        </div>
      </header>
      {hasSidebar && (
        <>
          <button
            type="button"
            className="sidebar-overlay"
            data-open={open}
            aria-label={t("Close navigation")}
            onClick={() => setOpen(false)}
            tabIndex={-1}
          />
          <aside
            id="sidebar"
            className="sidebar"
            data-open={open}
            aria-label={t("Navigation")}
            inert={collapsed && !open ? true : undefined}
          >
            <div className="sidebar-panel" ref={panel}>
              <div className="sidebar-head">
                {brand}
                <button
                  type="button"
                  className="icon-btn sidebar-fold"
                  aria-label={t("Hide the sidebar")}
                  title={t("Hide the sidebar")}
                  onClick={() => fold(true)}
                >
                  <PanelLeft size={18} aria-hidden />
                </button>
                <button
                  type="button"
                  className="icon-btn sidebar-close"
                  aria-label={t("Close navigation")}
                  onClick={() => setOpen(false)}
                >
                  <X size={18} aria-hidden />
                </button>
              </div>
              {sidebar}
            </div>
          </aside>
          {collapsed && (
            <div className="sidebar-float">
              <button
                type="button"
                className="icon-btn"
                aria-label={t("Show the sidebar")}
                title={t("Show the sidebar")}
                onClick={() => fold(false)}
              >
                <PanelLeft size={18} aria-hidden />
              </button>
              {floating}
            </div>
          )}
        </>
      )}
      <div className="content" inert={open ? true : undefined}>
        {children}
      </div>
    </div>
  );
}

/** Light and dark, both visible, the current one marked; one click switches (kept in a cookie). */
export function ThemeSwitch() {
  const t = useT();
  const [dark, setDark] = useState<boolean | null>(null);
  useEffect(() => {
    const th = document.documentElement.dataset.theme;
    setDark(th ? th === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches);
  }, []);
  const toggle = () => {
    const next = dark ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    setCookie("theme", next);
    setDark(!dark);
  };
  const label = dark ? t("Switch to light theme") : t("Switch to dark theme");
  return (
    <button type="button" className="theme-switch" onClick={toggle} aria-label={label} title={label}>
      <Sun size={14} aria-hidden data-on={dark === false} />
      <Moon size={14} aria-hidden data-on={dark === true} />
    </button>
  );
}

/**
 * DE / EN: switches the interface for this browser (a cookie) and redraws the page. Pages people
 * wrote stay as written; the built-in pages follow while nobody has edited them.
 */
export function LangToggle() {
  const t = useT();
  const lang = useLang();
  const router = useRouter();
  const next = lang === "de" ? "en" : "de";
  const label = next === "en" ? "Switch to English" : "Auf Deutsch umschalten";
  return (
    <button
      type="button"
      className="icon-btn lang-btn"
      lang={next}
      aria-label={label}
      title={label}
      onClick={() => {
        setCookie("lang", next);
        document.documentElement.lang = next;
        router.refresh();
      }}
    >
      <Languages size={16} aria-hidden />
      <span aria-hidden>{next.toUpperCase()}</span>
      <span className="sr-only">{t("Language")}</span>
    </button>
  );
}

export function LogoutButton() {
  const t = useT();
  const router = useRouter();
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label={t("Sign out")}
      title={t("Sign out")}
      onClick={async () => {
        await call("/api/auth/logout", "POST");
        router.push("/");
        router.refresh();
      }}
    >
      <LogOut size={16} aria-hidden />
    </button>
  );
}

type WikiEvent = {
  type: "page.created" | "page.updated" | "page.deleted" | "page.access" | "page.translated";
  slug: string;
  rev?: number;
};

/** Subscribes to server-sent events so every open page reflects edits as they happen. */
export function LiveUpdates({ slug, rev, editing = false }: { slug?: string; rev?: number; editing?: boolean }) {
  const t = useT();
  const router = useRouter();
  const [note, setNote] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const es = new EventSource("/api/events");
    es.addEventListener("wiki", (m) => {
      let e: WikiEvent;
      try {
        e = JSON.parse((m as MessageEvent<string>).data);
      } catch {
        return;
      }
      const mine = !!slug && e.slug === slug;
      if (mine && e.type === "page.deleted") {
        router.push("/");
        router.refresh();
        return;
      }
      if (mine && e.type === "page.updated" && e.rev !== undefined && rev !== undefined && e.rev <= rev) return;
      if (e.type === "page.translated") {
        // a new or changed translation: menus and (when it is shown) the page; never while editing
        if (editing) return;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => router.refresh(), 150);
        return;
      }
      if (e.type === "page.access") {
        // who may see it changed: reload (a page that's private for this reader now is gone for them)
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => router.refresh(), 150);
        return;
      }
      if (editing && mine) {
        setNote(msg("Someone else just saved this page. Your changes are kept here — saving will ask you to merge."));
        return;
      }
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => router.refresh(), 150);
      if (mine) {
        setNote(msg("This page was just updated."));
        setTimeout(() => setNote(null), 4000);
      }
    });
    return () => {
      es.close();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [slug, rev, editing, router]);
  if (!note) return null;
  return (
    <div className="toast" role="status">
      <RefreshCw size={16} aria-hidden />
      <span>{t(note)}</span>
      <button type="button" onClick={() => setNote(null)}>
        {t("Dismiss")}
      </button>
    </div>
  );
}
