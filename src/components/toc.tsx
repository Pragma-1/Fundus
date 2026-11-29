"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { AlignLeft, ChevronDown } from "lucide-react";
import { useT } from "./i18n";

export type TocItem = { id: string; text: string; level: number };

/**
 * Which sections are on screen: a heading is active while any part of its section (from it to the
 * next heading) is visible below the sticky bars. Several can be active at once.
 */
function useActive(items: TocItem[]): boolean[] {
  const [active, setActive] = useState<boolean[]>(() => items.map(() => false));
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      // below whatever sticks to the top: the narrow screens' bar, the "on this page" bar
      let top = 0;
      for (const el of document.querySelectorAll(".nav, .toc-bar")) {
        const r = el.getBoundingClientRect();
        if (r.height > 0 && r.top <= 1) top = Math.max(top, r.bottom);
      }
      const bottom = window.innerHeight;
      const tops = items.map((it) => document.getElementById(it.id)?.getBoundingClientRect().top ?? NaN);
      const end = document.querySelector(".doc .md")?.getBoundingClientRect().bottom ?? bottom;
      const next = tops.map((t, i) => {
        if (Number.isNaN(t)) return false;
        let to = end;
        for (let k = i + 1; k < tops.length; k++)
          if (!Number.isNaN(tops[k])) {
            to = tops[k];
            break;
          }
        return t < bottom && to > top + 1;
      });
      setActive((prev) => (prev.length === next.length && prev.every((v, i) => v === next[i]) ? prev : next));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [items]);
  return active;
}

/** Horizontal place of an entry's line, by how deep its heading is below the shallowest one. */
const lineX = (depth: number) => [0, 10, 20][Math.min(depth, 2)];

/**
 * The entries with a thin line along them that steps in for deeper headings; the visible sections
 * are drawn over it in the accent colour.
 */
function TocList({ items, active, onPick }: { items: TocItem[]; active: boolean[]; onPick?: () => void }) {
  const box = useRef<HTMLUListElement>(null);
  const [geo, setGeo] = useState<{ d: string; w: number; h: number; spans: [number, number][] } | null>(null);
  const xs = useMemo(() => {
    const min = Math.min(...items.map((i) => i.level));
    return items.map((it) => lineX(it.level - min));
  }, [items]);

  const measure = useCallback(() => {
    const ul = box.current;
    if (!ul) return;
    const links = [...ul.querySelectorAll<HTMLElement>(":scope > li > a")];
    if (!links.length || links.length !== xs.length) return;
    const spans: [number, number][] = links.map((a) => [a.offsetTop, a.offsetTop + a.offsetHeight]);
    let d = "";
    const at = xs.map((x) => x + 0.5);
    spans.forEach(([top, bottom], i) => {
      const x = at[i];
      const bend = (j: number) => j >= 0 && j < at.length && at[j] !== x;
      const y0 = top + (bend(i - 1) ? 6 : 0);
      const y1 = bottom - (bend(i + 1) ? 6 : 0);
      if (i === 0) d += `M${x} ${y0}`;
      d += `L${x} ${y1}`;
      if (bend(i + 1)) d += `C${x} ${bottom} ${at[i + 1]} ${bottom} ${at[i + 1]} ${bottom + 6}`;
    });
    const h = spans[spans.length - 1][1];
    setGeo({ d, w: Math.max(...at) + 2, h, spans });
  }, [xs]);

  useLayoutEffect(() => {
    measure();
    const ro = new ResizeObserver(measure);
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, [measure]);

  const first = active.indexOf(true);
  const last = active.lastIndexOf(true);
  const clip =
    geo && first >= 0
      ? `polygon(0 ${geo.spans[first][0]}px, 100% ${geo.spans[first][0]}px, 100% ${geo.spans[last][1]}px, 0 ${geo.spans[last][1]}px)`
      : "polygon(0 0, 100% 0, 100% 0, 0 0)";

  return (
    <ul className="toc-list" ref={box}>
      {geo && (
        <li className="toc-track" aria-hidden>
          <svg width={geo.w} height={geo.h} viewBox={`0 0 ${geo.w} ${geo.h}`}>
            <path d={geo.d} className="toc-line" />
          </svg>
          <svg width={geo.w} height={geo.h} viewBox={`0 0 ${geo.w} ${geo.h}`} style={{ clipPath: clip }}>
            <path d={geo.d} className="toc-thumb" />
          </svg>
        </li>
      )}
      {items.map((it, i) => (
        <li key={it.id}>
          <a
            href={`#${it.id}`}
            data-active={active[i] || undefined}
            style={{ paddingInlineStart: `${xs[i] + 14}px` }}
            onClick={onPick}
          >
            {it.text}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** "On this page" beside the text, on wide screens. */
export function TocAside({ items }: { items: TocItem[] }) {
  const t = useT();
  const active = useActive(items);
  return (
    <aside className="toc" aria-labelledby="toc-title">
      <p id="toc-title" className="toc-title">
        <AlignLeft size={15} aria-hidden />
        {t("On this page")}
      </p>
      <TocList items={items} active={active} />
    </aside>
  );
}

/**
 * "On this page" on narrower screens: a bar at the top of the page that folds open, and shows how
 * far down the page you are and where.
 */
export function TocBar({ items }: { items: TocItem[] }) {
  const t = useT();
  const active = useActive(items);
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (bar.current && !bar.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const current = active.indexOf(true);
  const done = current < 0 ? 0 : (active.lastIndexOf(true) + 1) / items.length;
  const r = 6.5;
  const c = 2 * Math.PI * r;

  return (
    <div className="toc-bar" ref={bar} data-open={open}>
      <button type="button" className="toc-bar-btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="toc-ring">
          <circle cx="8" cy="8" r={r} className="toc-ring-bg" />
          <circle
            cx="8"
            cy="8"
            r={r}
            className="toc-ring-fg"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - done)}
            transform="rotate(-90 8 8)"
          />
        </svg>
        <span className="toc-bar-label">
          {current >= 0 ? (
            <>
              <span className="sr-only">{t("On this page")}: </span>
              {items[current].text}
            </>
          ) : (
            t("On this page")
          )}
        </span>
        <ChevronDown size={16} aria-hidden className="toc-bar-chev" />
      </button>
      {open && (
        <div className="toc-bar-pop">
          <TocList items={items} active={active} onPick={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}
