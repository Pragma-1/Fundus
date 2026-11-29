import Link from "next/link";
import { ChevronLeft, ChevronRight, FileText } from "lucide-react";
import type { ReactNode } from "react";
import { TocAside, TocBar, type TocItem } from "./toc";

type Ref = { slug: string; title: string };

/** Where the page sits: its chapters, then the page itself (marked). */
export function Breadcrumb({
  label,
  trail,
  current,
  href,
}: {
  label: string;
  trail: Ref[];
  current: string;
  href: (slug: string) => string;
}) {
  if (!trail.length) return null;
  return (
    <nav className="crumbs" aria-label={label}>
      <ol>
        {trail.map((c) => (
          <li key={c.slug}>
            <Link href={href(c.slug)}>{c.title}</Link>
            <ChevronRight size={14} aria-hidden />
          </li>
        ))}
        <li aria-current="page">{current}</li>
      </ol>
    </nav>
  );
}

/**
 * A page of the wiki: breadcrumb, title, a line about it, the actions under a rule, the text,
 * and "on this page" beside it (or folded into a bar above it on narrower screens).
 */
export function DocPage({
  toc,
  crumbs,
  title,
  description,
  badges,
  actions,
  notice,
  children,
}: {
  toc: TocItem[];
  crumbs?: ReactNode;
  title: string;
  description?: ReactNode;
  badges?: ReactNode;
  actions?: ReactNode;
  notice?: ReactNode;
  children: ReactNode;
}) {
  const withToc = toc.length > 1;
  return (
    <div className={`doc${withToc ? " has-toc" : ""}`}>
      {withToc && <TocBar items={toc} />}
      <article className="doc-article">
        {crumbs}
        {notice}
        <header className="doc-head">
          <h1>{title}</h1>
          {description && <p className="doc-desc">{description}</p>}
          {badges}
          {actions && <div className="doc-actions">{actions}</div>}
        </header>
        {children}
      </article>
      {withToc && <TocAside items={toc} />}
    </div>
  );
}

/** Pages as cards: the subpages of a chapter, the pages that link here. */
export function PageCards({
  title,
  icon,
  pages,
  href,
}: {
  title: ReactNode;
  icon?: ReactNode;
  pages: Ref[];
  href: (slug: string) => string;
}) {
  if (!pages.length) return null;
  return (
    <section className="page-cards">
      <h2 className="section-title">
        {icon}
        {title}
      </h2>
      <ul className="cards">
        {pages.map((p) => (
          <li key={p.slug}>
            <Link className="page-card" href={href(p.slug)}>
              <span className="card-icon" aria-hidden>
                <FileText size={16} />
              </span>
              <span className="card-title">{p.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Previous and next page in reading order, as two cards. */
export function Pager({
  label,
  prev,
  next,
  prevLabel,
  nextLabel,
  href,
}: {
  label: string;
  prev: Ref | null;
  next: Ref | null;
  prevLabel: string;
  nextLabel: string;
  href: (slug: string) => string;
}) {
  if (!prev && !next) return null;
  return (
    <nav className={`pager${prev && next ? "" : " single"}`} aria-label={label}>
      {prev && (
        <Link href={href(prev.slug)} className="pager-prev" rel="prev">
          <span className="pager-title">
            <ChevronLeft size={16} aria-hidden />
            {prev.title}
          </span>
          <span className="pager-hint">{prevLabel}</span>
        </Link>
      )}
      {next && (
        <Link href={href(next.slug)} className="pager-next" rel="next">
          <span className="pager-title">
            {next.title}
            <ChevronRight size={16} aria-hidden />
          </span>
          <span className="pager-hint">{nextLabel}</span>
        </Link>
      )}
    </nav>
  );
}
