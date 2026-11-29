import Link from "next/link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { Link2 } from "lucide-react";
import { getPage } from "@/lib/pages";
import { renderMarkdown } from "@/lib/markdown";
import { getLang } from "@/lib/i18n-server";
import { formatDate, makeT } from "@/lib/i18n";
import { getSettings, renderSettings } from "@/lib/settings";
import { localTitle, localVersions, shownPage } from "@/lib/system-pages";
import { resolveShare, touchShare, type ShareScope } from "@/lib/shares";
import { clientIp } from "@/lib/net";
import { consume } from "@/lib/rate-limit";
import { SLUG_RE } from "@/lib/validate";
import { LangToggle, Layout, ThemeSwitch } from "./chrome";
import { Brand, SiteFoot, sidebarFolded } from "./shell";
import { DocPage, Pager } from "./doc";
import { EmbedActivator } from "./embeds";
import { DownloadMenu } from "./page-actions";

const MEDIA_ATTR = /(\s(?:src|href|poster)=")\/media\/([A-Za-z0-9_-]{16,40}\.(?:png|jpg|gif|webp|mp4|webm|ogv|mov))"/g;
const PAGE_HREF = /(\shref=")\/w\/([a-z0-9]+(?:-[a-z0-9]+)*)((?:#[^"]*)?)"/g;

/**
 * The rendered page's links for a shared link's visitor: pages inside the share stay inside it,
 * files come through the share (the visitor has no other access). Runs on sanitised HTML, whose
 * attribute values are always double-quoted and escaped.
 */
export function rewriteForShare(html: string, token: string, inScope: Set<string>): string {
  return html
    .replace(MEDIA_ATTR, (_m, pre: string, name: string) => `${pre}/s/media/${token}/${name}"`)
    .replace(PAGE_HREF, (m, pre: string, slug: string, hash: string) =>
      inScope.has(slug) ? `${pre}/s/${token}/${slug}${hash}"` : m,
    );
}

/** One request's look-up of a link, with a per-address limit so nobody can hammer the token space. */
async function shareFor(token: string): Promise<ShareScope> {
  const ip = clientIp(await headers());
  if (ip && !(await consume(`share-view:${ip}`, 300, 300))) notFound();
  const scope = await resolveShare(token);
  if (!scope) notFound();
  return scope;
}

/** The page a share shows at `slug` (the shared page itself without one), or null. */
function pageInShare(scope: ShareScope, slug?: string) {
  if (slug === undefined) return scope.pages[0];
  if (!SLUG_RE.test(slug) || slug.length > 80) return null;
  return scope.pages.find((p) => p.slug === slug) ?? null;
}

/** Read-only view of a shared page: no account, no menu of the wiki, only what the link opens. */
export async function ShareView({ token, slug }: { token: string; slug?: string }) {
  const scope = await shareFor(token);
  const entry = pageInShare(scope, slug);
  if (!entry) notFound();
  const stored = await getPage(entry.slug);
  if (!stored) notFound();
  await touchShare(scope.id);
  const [cfg, lang] = [await getSettings(), await getLang()];
  const t = makeT(lang);
  const local = await localVersions(lang);
  const shown = await shownPage(stored, lang);
  const page = shown.page;
  const pages = scope.pages.map((p) => localTitle(p, local));
  const inScope = new Set(pages.map((p) => p.slug));
  const { html, toc } = renderMarkdown(page.content, {
    lang,
    ...renderSettings(cfg),
  });
  const at = pages.findIndex((p) => p.slug === page.slug);
  const prev = at > 0 ? pages[at - 1] : null,
    next = at >= 0 && at < pages.length - 1 ? pages[at + 1] : null;
  const href = (s: string) => `/s/${token}/${s}`;
  const tools = (
    <>
      <LangToggle />
      <ThemeSwitch />
    </>
  );
  const many = pages.length > 1;
  return (
    <>
      <a className="skip" href="#main">
        {t("Skip to content")}
      </a>
      <Layout
        brand={<Brand name={cfg.site_name} href={null} />}
        nav={many ? undefined : tools}
        hasSidebar={many}
        collapsed={await sidebarFolded()}
        sidebar={
          <>
            <nav className="sidebar-scroll" aria-labelledby="sidebar-pages">
              <h2 id="sidebar-pages" className="sidebar-sep">
                {t("Shared pages")}
              </h2>
              <ul className="tree share-tree">
                {pages.map((p) => (
                  <li key={p.id} style={{ paddingInlineStart: `${p.depth * 0.75}rem` }}>
                    <Link href={href(p.slug)} aria-current={p.slug === page.slug ? "page" : undefined}>
                      <span className="tree-title">{p.title}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
            <div className="sidebar-foot">
              <div className="sidebar-tools">{tools}</div>
            </div>
          </>
        }
      >
        <main id="main" className="sheet doc-sheet">
          <DocPage
            toc={toc}
            notice={
              <div className="notice share-banner" role="note">
                <Link2 size={16} aria-hidden />
                <span>{t("Shared with you as a link: read-only.")}</span>
              </div>
            }
            title={page.title}
            description={t("Updated {date}", { date: formatDate(page.updated_at, lang) })}
            actions={
              <DownloadMenu
                items={[
                  {
                    href: `/s/html/${token}/${page.slug}`,
                    label: "HTML",
                    hint: t("One file with pictures, opens in any browser"),
                  },
                  { href: `/s/pdf/${token}/${page.slug}`, label: "PDF", hint: t("To print or pass on") },
                ]}
              />
            }
          >
            {/* Safe: output of renderMarkdown() (sanitised); only our own link targets are rewritten. */}
            <div className="md" dangerouslySetInnerHTML={{ __html: rewriteForShare(html, token, inScope) }} />
            <Pager
              label={t("Previous and next page")}
              prev={prev}
              next={next}
              prevLabel={t("Previous")}
              nextLabel={t("Next")}
              href={href}
            />
          </DocPage>
        </main>
        <SiteFoot />
      </Layout>
      <EmbedActivator />
    </>
  );
}

/** Title for the browser tab, never indexed by search engines. */
export async function shareMetadata(token: string, slug?: string) {
  const lang = await getLang();
  const scope = await resolveShare(token);
  const entry = scope ? pageInShare(scope, slug) : null;
  const robots = { index: false, follow: false };
  if (!entry) return { title: makeT(lang)("Page not found"), robots };
  return { title: localTitle(entry, await localVersions(lang)).title, robots };
}
