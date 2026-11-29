import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { History, Languages, Link2, Lock, Pencil } from "lucide-react";
import { Shell } from "@/components/shell";
import { Breadcrumb, DocPage, PageCards, Pager } from "@/components/doc";
import { DeleteButton, DownloadMenu } from "@/components/page-actions";
import { AccessButton, ShareButton } from "@/components/access-share";
import { Notice } from "@/components/ui";
import { gate, mayRead } from "@/lib/guard";
import {
  backlinks,
  breadcrumbs,
  descendantCount,
  getTree,
  getVisiblePage,
  readingOrder,
  type TreeNode,
} from "@/lib/pages";
import { accessInfo, accessName, levelOf } from "@/lib/access";
import { getCurrentUser } from "@/lib/session-cookie";
import { renderMarkdown } from "@/lib/markdown";
import { getLang } from "@/lib/i18n-server";
import { formatDate, makeT } from "@/lib/i18n";
import { SLUG_RE } from "@/lib/validate";
import { getSettings, renderSettings } from "@/lib/settings";
import { localTitle, localTree, localVersions, shownPage } from "@/lib/system-pages";
import { isUiLang } from "@/lib/translation";
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }>; searchParams?: Promise<{ moved?: string; lang?: string }> };
const find = (nodes: TreeNode[], id: number): TreeNode | undefined => {
  for (const n of nodes) {
    if (n.id === id) return n;
    const f = find(n.children, id);
    if (f) return f;
  }
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  if (!(await mayRead())) return {}; // the page redirects to the sign-in; its title stays private
  const lang = await getLang();
  const page =
    SLUG_RE.test(slug) && slug.length <= 80 ? await getVisiblePage(slug, levelOf(await getCurrentUser())) : undefined;
  return { title: page ? localTitle(page, await localVersions(lang)).title : makeT(lang)("Page not found") };
}

export default async function WikiPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const sp = await searchParams;
  const moved = sp?.moved === "1";
  const user = await gate("read");
  if (!SLUG_RE.test(slug) || slug.length > 80) notFound();
  const level = levelOf(user);
  const stored = await getVisiblePage(slug, level);
  if (!stored) notFound();
  const lang = await getLang();
  const t = makeT(lang);
  const local = await localVersions(lang);
  // ?lang= shows one language explicitly (the original's or a version's); otherwise the reader's
  const shown = await shownPage(stored, lang, { show: isUiLang(sp?.lang) ? sp.lang : undefined });
  const page = shown.page;
  const ver = shown.version;
  const shownLang = ver ? ver.lang : shown.original;
  const children = find(localTree(await getTree(level), local), page.id)?.children ?? [];
  const canEdit = !!user && user.role !== "viewer";
  const canDelete = !!user && (user.role === "admin" || (user.role !== "viewer" && page.created_by === user.id));
  const crumbs = (await breadcrumbs(page)).map((c) => localTitle(c, local));
  const linkedFrom = (await backlinks(page.slug, level)).map((b) => localTitle(b, local));
  const order = (await readingOrder(level)).map((o) => localTitle(o, local));
  const access = await accessInfo(page.id);
  const isAdmin = !!user && user.role === "admin";
  const subpages = isAdmin ? await descendantCount(page.id) : 0;
  const at = order.findIndex((o) => o.slug === page.slug);
  const prev = at > 0 ? order[at - 1] : null,
    next = at >= 0 && at < order.length - 1 ? order[at + 1] : null;
  const cfg = await getSettings();
  const { html, toc } = renderMarkdown(page.content, { lang, ...renderSettings(cfg) });
  // editors may add the version in the language they read in
  const mayAddVersion = canEdit && !shown.builtin && !ver && lang !== shown.original && !shown.versions.includes(lang);
  const langQ = shown.versions.length ? `?lang=${shownLang}` : "";
  const href = (s: string) => `/w/${s}`;
  return (
    <Shell active={page.slug} rev={page.rev} doc>
      <DocPage
        toc={toc}
        crumbs={<Breadcrumb label={t("Breadcrumb")} trail={crumbs} current={page.title} href={href} />}
        notice={
          <>
            {moved && canEdit && (
              <Notice>
                {t(
                  "Restored from the trash. Another page took the old address meanwhile, so this one is now at /w/{slug}.",
                  {
                    slug: page.slug,
                  },
                )}
              </Notice>
            )}
          </>
        }
        title={page.title}
        description={
          <>
            {ver ? (
              <>
                {t("Updated {date}", { date: formatDate(ver.updatedAt, lang) })}
                {ver.updatedBy ? ` · ${t("by {name}", { name: ver.updatedBy })}` : ""} ·{" "}
                {t("version {n}", { n: ver.rev })}
              </>
            ) : (
              <>
                {t("Updated {date}", { date: formatDate(page.updated_at, lang) })}
                {page.editor
                  ? ` · ${t("by {name}", { name: page.editor })}`
                  : page.updated_by === null && page.rev > 1
                    ? ` · ${t("by a deleted account or the system")}`
                    : ""}{" "}
                · {t("version {n}", { n: page.rev })}
              </>
            )}
          </>
        }
        badges={
          access.effective > 0 && (
            <p className="private-badge">
              <Lock size={13} aria-hidden />
              {access.effective === 2 ? t("Private: only the owner") : t("Private: administrators and the owner")}
              {access.own < access.effective && access.from
                ? ` · ${t("set on “{title}”", { title: localTitle(access.from, local).title })}`
                : ""}
            </p>
          )
        }
        actions={
          <>
            {canEdit && (
              // edits what is shown: the version, or the page itself
              <Link className="btn sm" href={ver ? `/w/${page.slug}/edit/${ver.lang}` : `/w/${page.slug}/edit`}>
                <Pencil size={14} aria-hidden />
                {t("Edit")}
              </Link>
            )}
            {mayAddVersion && (
              <Link className="btn ghost sm" href={`/w/${page.slug}/edit/${lang}`}>
                <Languages size={14} aria-hidden />
                {t("Add a version in {lang}", { lang: t(LANG_NAME[lang]) })}
              </Link>
            )}
            {user && (
              <Link className="btn ghost sm" href={`/w/${page.slug}/history${ver ? `?lang=${ver.lang}` : ""}`}>
                <History size={14} aria-hidden />
                {t("History")}
              </Link>
            )}
            <DownloadMenu
              items={[
                ...(user
                  ? [
                      {
                        href: `/api/pages/${page.slug}/export${langQ}`,
                        label: "Markdown (.md)",
                        hint: t("The text as written, to edit elsewhere"),
                      },
                    ]
                  : []),
                {
                  href: `/api/pages/${page.slug}/html${langQ}`,
                  label: "HTML",
                  hint: t("One file with pictures, opens in any browser"),
                },
                { href: `/api/pages/${page.slug}/pdf${langQ}`, label: "PDF", hint: t("To print or pass on") },
              ]}
            />
            {isAdmin && (
              <AccessButton
                slug={page.slug}
                own={accessName(access.own)}
                inherited={accessName(access.inherited)}
                inheritedFrom={access.from ? localTitle(access.from, local).title : null}
                isOwner={!!user?.isOwner}
                subpages={subpages}
              />
            )}
            {isAdmin && <ShareButton slug={page.slug} hasChildren={subpages > 0} isPrivate={access.effective > 0} />}
            {canDelete && <DeleteButton slug={page.slug} title={page.title} />}
          </>
        }
      >
        {/* Safe: output of renderMarkdown() — raw HTML disabled at parse time, then allow-list sanitised. */}
        <div className="md" dangerouslySetInnerHTML={{ __html: html }} />
        <PageCards title={t("In this chapter")} pages={children} href={href} />
        <PageCards title={t("Linked from")} icon={<Link2 size={16} aria-hidden />} pages={linkedFrom} href={href} />
        <Pager
          label={t("Previous and next page")}
          prev={prev}
          next={next}
          prevLabel={t("Previous")}
          nextLabel={t("Next")}
          href={href}
        />
      </DocPage>
    </Shell>
  );
}

const LANG_NAME = { de: "German", en: "English" } as const;
