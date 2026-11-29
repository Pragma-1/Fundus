import Link from "next/link";
import { BookOpen, FilePlus2, FileText } from "lucide-react";
import { SearchButton } from "@/components/search-dialog";
import { Shell } from "@/components/shell";
import { gate } from "@/lib/guard";
import { getTree, recentPages, type TreeNode } from "@/lib/pages";
import { getSettings } from "@/lib/settings";
import { levelOf } from "@/lib/access";
import { getLang } from "@/lib/i18n-server";
import { localTitle, localTree, localVersions } from "@/lib/system-pages";
import { formatDate, makeT } from "@/lib/i18n";
export const dynamic = "force-dynamic";

const flatten = (n: TreeNode): TreeNode[] => n.children.flatMap((c) => [c, ...flatten(c)]);

export default async function Home() {
  const user = await gate("read");
  const cfg = await getSettings();
  const lang = await getLang();
  const local = await localVersions(lang);
  const level = levelOf(user);
  const tree = localTree(await getTree(level), local);
  const recent = (await recentPages(level, 8)).map((r) => localTitle(r, local));
  const canEdit = !!user && user.role !== "viewer";
  const t = makeT(lang);
  const MAX = 6;
  return (
    <Shell>
      <section className="hero">
        <h1>{cfg.site_name}</h1>
        <p>{t("Chapters and pages, kept current by the people who use them.")}</p>
        {!user && (
          <p className="hero-note">
            {t("You’re reading in view-only mode.")} <Link href="/login">{t("Sign in to edit.")}</Link>
          </p>
        )}
        {canEdit && (
          <div className="row">
            <Link className="btn" href="/new">
              <FilePlus2 size={16} aria-hidden />
              {t("New page")}
            </Link>
            <SearchButton />
          </div>
        )}
      </section>
      {tree.length === 0 ? (
        <div className="empty">
          {t("Nothing has been written yet.")}
          {canEdit && (
            <>
              {" "}
              <Link href="/new">{t("Write the first page")}</Link>
            </>
          )}
        </div>
      ) : (
        <>
          <h2 className="section-title">{t("Chapters")}</h2>
          <ul className="chapters">
            {tree.map((c) => {
              const pages = flatten(c);
              return (
                <li className="chapter" key={c.id}>
                  <h2>
                    <span className="card-icon" aria-hidden>
                      {c.children.length ? <BookOpen size={16} /> : <FileText size={16} />}
                    </span>
                    <Link href={`/w/${c.slug}`}>{c.title}</Link>
                  </h2>
                  {pages.length > 0 && (
                    <ul>
                      {pages.slice(0, MAX).map((p) => (
                        <li key={p.id}>
                          <Link href={`/w/${p.slug}`}>{p.title}</Link>
                        </li>
                      ))}
                      {pages.length > MAX && (
                        <li className="more">
                          <Link href={`/w/${c.slug}`}>{t("and {n} more", { n: pages.length - MAX })}</Link>
                        </li>
                      )}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {recent.length > 0 && (
        <>
          <h2 className="section-title">{t("Recently changed")}</h2>
          <ul className="recent">
            {recent.map((p) => (
              <li key={p.id}>
                <Link href={`/w/${p.slug}`}>{p.title}</Link>
                <time dateTime={new Date(p.updated_at * 1000).toISOString()}>{formatDate(p.updated_at, lang)}</time>
              </li>
            ))}
          </ul>
        </>
      )}
    </Shell>
  );
}
