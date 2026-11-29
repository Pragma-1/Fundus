import Link from "next/link";
import { cookies } from "next/headers";
import {
  BookOpen,
  ChevronRight,
  FilePlus2,
  FileUp,
  History,
  ListChecks,
  Lock,
  LogIn,
  Settings,
  Trash2,
} from "lucide-react";
import type { ReactNode } from "react";
import { getCurrentUser } from "@/lib/session-cookie";
import { getSettings } from "@/lib/settings";
import { getTree, type TreeNode } from "@/lib/pages";
import { trashCount } from "@/lib/trash";
import { levelOf } from "@/lib/access";
import { getLang } from "@/lib/i18n-server";
import { localTree, localVersions } from "@/lib/system-pages";
import { makeT } from "@/lib/i18n";
import { LangToggle, Layout, LiveUpdates, LogoutButton, ThemeSwitch } from "./chrome";
import { EmbedActivator } from "./embeds";
import { SearchDialog, SearchIconButton, SearchTrigger } from "./search-dialog";
import { IdentityProvider } from "./identity";
import { identityContext } from "@/lib/sso";
import { now } from "@/lib/db";

const contains = (n: TreeNode, slug?: string): boolean =>
  !!slug && (n.slug === slug || n.children.some((c) => contains(c, slug)));

type LockLabels = { 1: string; 2: string };

/** A private page or section in the menu: a small lock, its meaning for screen readers and on hover. */
function TreeLink({ n, active, locks }: { n: TreeNode; active?: string; locks: LockLabels }) {
  const lock = n.access === 1 || n.access === 2 ? locks[n.access] : null;
  return (
    <Link href={`/w/${n.slug}`} aria-current={n.slug === active ? "page" : undefined}>
      <span className="tree-title">{n.title}</span>
      {lock && (
        <span className="tree-lock" title={lock}>
          <Lock size={12} aria-hidden />
          <span className="sr-only">{lock}</span>
        </span>
      )}
    </Link>
  );
}

/**
 * The page tree. A chapter is a <details>: it opens and closes without JavaScript, and is open
 * when the current page is in it. Nesting is drawn as a line on the left; the current page marks it.
 */
function Tree({
  nodes,
  active,
  locks,
  depth = 0,
}: {
  nodes: TreeNode[];
  active?: string;
  locks: LockLabels;
  depth?: number;
}) {
  return (
    <ul className="tree" data-depth={depth}>
      {nodes.map((n) => (
        <li key={n.id}>
          {n.children.length ? (
            <details open={contains(n, active)}>
              <summary>
                <TreeLink n={n} active={active} locks={locks} />
                <ChevronRight className="chev" size={16} aria-hidden />
              </summary>
              <Tree nodes={n.children} active={active} locks={locks} depth={depth + 1} />
            </details>
          ) : (
            <TreeLink n={n} active={active} locks={locks} />
          )}
        </li>
      ))}
    </ul>
  );
}

/** Logo and name of the wiki: the sidebar's head, and the bar of narrow screens. */
export function Brand({ name, href = "/" }: { name: string; href?: string | null }) {
  const inner = (
    <>
      <span className="brand-mark" aria-hidden>
        <BookOpen size={16} />
      </span>
      <span className="brand-name">{name}</span>
    </>
  );
  return href ? (
    <Link className="brand" href={href}>
      {inner}
    </Link>
  ) : (
    <span className="brand">{inner}</span>
  );
}

/** Privacy, terms, imprint: at the foot of every page. */
export async function SiteFoot() {
  const cfg = await getSettings();
  const t = makeT(await getLang());
  return (
    <footer className="site-foot">
      <nav aria-label={t("Legal")}>
        {cfg.legal_privacy_enabled ? (
          <Link href="/privacy">{t("Privacy")}</Link>
        ) : (
          cfg.legal_privacy_url && (
            <a href={cfg.legal_privacy_url} rel="noopener noreferrer">
              {t("Privacy")}
            </a>
          )
        )}
        {cfg.legal_terms_enabled && <Link href="/terms">{t("Terms of use")}</Link>}
        {cfg.legal_imprint_enabled && <Link href="/imprint">{t("Imprint")}</Link>}
      </nav>
      <span>{cfg.site_name}</span>
    </footer>
  );
}

/** Whether this browser has folded the sidebar away (a cookie, so the page is drawn that way at once). */
export async function sidebarFolded() {
  return (await cookies()).get("sidebar")?.value === "folded";
}

export async function Shell({
  children,
  active,
  live = true,
  rev,
  editing = false,
  wide = false,
  doc = false,
}: {
  children: ReactNode;
  active?: string;
  live?: boolean;
  rev?: number;
  editing?: boolean;
  /** lists and settings: the whole width */
  wide?: boolean;
  /** a page of the wiki: text column and table of contents lay themselves out */
  doc?: boolean;
}) {
  const [user, cfg, lang] = [await getCurrentUser(), await getSettings(), await getLang()];
  const t = makeT(lang);
  const canRead = !!user || cfg.public_read;
  const canEdit = !!user && user.role !== "viewer" && !user.needs2faSetup;
  const level = levelOf(user);
  const tree = canRead ? localTree(await getTree(level), await localVersions(lang)) : [];
  const trashed = canEdit ? await trashCount(level) : 0;
  const sidebar = (
    <>
      {canRead && <SearchTrigger />}
      <nav className="sidebar-scroll" aria-labelledby="sidebar-pages">
        <h2 id="sidebar-pages" className="sr-only">
          {t("Pages")}
        </h2>
        {tree.length ? (
          <Tree
            nodes={tree}
            active={active}
            locks={{ 1: t("Private: administrators and the owner"), 2: t("Private: only the owner") }}
          />
        ) : (
          <p className="sidebar-empty">{canRead ? t("No pages yet.") : t("Sign in to read.")}</p>
        )}
        {(canEdit || user) && (
          <>
            <p className="sidebar-sep">{t("Wiki")}</p>
            <ul className="tree tools">
              {canEdit && (
                <li>
                  <Link href="/new">
                    <FilePlus2 size={16} aria-hidden />
                    {t("New page")}
                  </Link>
                </li>
              )}
              {canEdit && (
                <li>
                  <Link href="/new?import=1" title={t("Import a Markdown or HTML file as a new page")}>
                    <FileUp size={16} aria-hidden />
                    {t("Import file")}
                  </Link>
                </li>
              )}
              {user && (
                <li>
                  <Link href="/changes">
                    <History size={16} aria-hidden />
                    {t("Recent changes")}
                  </Link>
                </li>
              )}
              {canEdit && (
                <li>
                  <Link href="/pages">
                    <ListChecks size={16} aria-hidden />
                    {t("Manage pages")}
                  </Link>
                </li>
              )}
              {canEdit && (
                <li>
                  <Link href="/trash">
                    <Trash2 size={16} aria-hidden />
                    {t("Trash")}
                    {trashed > 0 && (
                      <span className="count" aria-label={t("{n} pages", { n: trashed })}>
                        {trashed}
                      </span>
                    )}
                  </Link>
                </li>
              )}
            </ul>
          </>
        )}
      </nav>
      <div className="sidebar-foot">
        <div className="sidebar-user">
          {user ? (
            <>
              <Link className="user-link" href="/account" title={t("Account")}>
                <span className="avatar" aria-hidden>
                  {user.username.slice(0, 1).toUpperCase()}
                </span>
                <span className="user-name">{user.username}</span>
              </Link>
              <LogoutButton />
            </>
          ) : (
            <Link className="user-link" href="/login">
              <LogIn size={16} aria-hidden />
              <span>{t("Sign in")}</span>
            </Link>
          )}
        </div>
        <div className="sidebar-tools">
          {user?.role === "admin" && (
            <Link className="icon-btn" href="/settings" aria-label={t("Settings")} title={t("Settings")}>
              <Settings size={16} aria-hidden />
            </Link>
          )}
          <LangToggle />
          <ThemeSwitch />
        </div>
      </div>
    </>
  );
  const main = (
    <main id="main" className={`sheet${wide ? " wide" : ""}${doc ? " doc-sheet" : ""}`}>
      {user ? (
        <IdentityProvider value={{ ...(await identityContext(user)), now: now() }}>{children}</IdentityProvider>
      ) : (
        children
      )}
    </main>
  );
  return (
    <>
      <a className="skip" href="#main">
        {t("Skip to content")}
      </a>
      <Layout
        brand={<Brand name={cfg.site_name} />}
        nav={canRead ? <SearchIconButton /> : undefined}
        floating={canRead ? <SearchIconButton /> : undefined}
        sidebar={sidebar}
        collapsed={await sidebarFolded()}
      >
        {main}
        <SiteFoot />
      </Layout>
      {canRead && <SearchDialog />}
      <EmbedActivator />
      {live && canRead && <LiveUpdates slug={active} rev={rev} editing={editing} />}
    </>
  );
}
