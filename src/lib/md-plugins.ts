import type { MarkdownIt as MD, StateCore, Token } from "markdown-it";
import normalizeEmojiOpts from "markdown-it-emoji/lib/normalize_opts.mjs";
import emojiDefs from "markdown-it-emoji/lib/data/full.mjs";
import emojiShortcuts from "markdown-it-emoji/lib/data/shortcuts.mjs";

/*
 * Linear-time versions of the few markdown-it plugin parts that were quadratic in the size of a
 * page: heading anchors (unique ids), task lists (finding the list of an item) and the text
 * replacements of emoji and abbreviations (each replacement copied the whole token list). With
 * those, a crafted 512 KB page could keep the server busy for minutes; the output is the same.
 */

type TokenCtor = new (type: string, tag: string, nesting: number) => Token;

/** Plain text of a heading (as markdown-it-anchor took it): text and inline code. */
const headingText = (inline: Token) =>
  (inline.children ?? [])
    .filter((c) => c.type === "text" || c.type === "code_inline")
    .map((c) => c.content)
    .join("");

/**
 * Ids for headings 1–4 (`h-…`, numbered when repeated) and the hidden "#" permalink after the
 * text — the markup markdown-it-anchor's ariaHidden permalink made.
 */
export function headingAnchors(md: MD, slugify: (s: string) => string) {
  md.core.ruler.push("heading_anchors", (state: StateCore) => {
    const used = new Set<string>();
    const next = new Map<string, number>();
    const Tok = state.Token as unknown as TokenCtor;
    const tokens = state.tokens;
    for (let i = 0; i + 1 < tokens.length; i++) {
      const t = tokens[i];
      if (t.type !== "heading_open" || Number(t.tag.slice(1)) > 4) continue;
      const inline = tokens[i + 1];
      if (inline.type !== "inline") continue;
      const base = slugify(headingText(inline));
      let id = base;
      if (used.has(id)) {
        let n = next.get(base) ?? 1;
        while (used.has(`${base}-${n}`)) n++;
        id = `${base}-${n}`;
        next.set(base, n + 1);
      }
      used.add(id);
      t.attrSet("id", id);
      const space = new Tok("text", "", 0);
      space.content = " ";
      const open = new Tok("link_open", "a", 1);
      open.attrs = [
        ["class", "anchor"],
        ["href", `#${id}`],
        ["aria-hidden", "true"],
      ];
      const sym = new Tok("html_inline", "", 0); // not text: the table of contents takes the heading's text
      sym.content = "#";
      const close = new Tok("link_close", "a", -1);
      (inline.children ??= []).push(space, open, sym, close);
    }
  });
}

/**
 * `- [ ] open` / `- [x] done` as checkboxes (shown, never editable), like markdown-it-task-lists:
 * the item gets class task-list-item, its list contains-task-list.
 */
export function taskLists(md: MD) {
  md.core.ruler.after("inline", "task_lists", (state: StateCore) => {
    const tokens = state.tokens;
    const Tok = state.Token as unknown as TokenCtor;
    const lists: Token[] = []; // open lists, innermost last
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.type === "bullet_list_open" || t.type === "ordered_list_open") lists.push(t);
      else if (t.type === "bullet_list_close" || t.type === "ordered_list_close") lists.pop();
      else if (
        t.type === "inline" &&
        i >= 2 &&
        tokens[i - 1].type === "paragraph_open" &&
        tokens[i - 2].type === "list_item_open" &&
        /^\[[ xX]\] /.test(t.content)
      ) {
        const first = t.children?.[0];
        if (!first || first.type !== "text" || !/^\[[ xX]\]/.test(first.content)) continue;
        const checked = first.content[1] !== " ";
        first.content = first.content.slice(3);
        t.content = t.content.slice(3);
        const box = new Tok("html_inline", "", 0);
        box.content = `<input class="task-list-item-checkbox"${checked ? ' checked=""' : ""} disabled="" type="checkbox">`;
        t.children!.unshift(box);
        tokens[i - 2].attrSet("class", "task-list-item");
        lists.at(-1)?.attrSet("class", "contains-task-list");
      }
    }
  });
}

/** Builds each inline token's children once (instead of copying the array per replacement). */
function replaceText(state: StateCore, split: (t: Token, autolinked: boolean) => Token[] | null) {
  for (const block of state.tokens) {
    if (block.type !== "inline" || !block.children) continue;
    let out: Token[] | null = null;
    let auto = 0;
    const kids = block.children;
    for (let i = 0; i < kids.length; i++) {
      const t = kids[i];
      if ((t.type === "link_open" || t.type === "link_close") && t.info === "auto") auto += t.nesting;
      const r = t.type === "text" ? split(t, auto > 0) : null;
      if (r) {
        out ??= kids.slice(0, i);
        for (const x of r) out.push(x); // (not push(...r): too many arguments for a long text)
      } else out?.push(t);
    }
    if (out) block.children = out;
  }
}

/** Emoji (`:smile:` and shortcuts like `:)`), as markdown-it-emoji with its full set, in one pass. */
export function emoji(md: MD) {
  const opts = normalizeEmojiOpts({ defs: emojiDefs, shortcuts: emojiShortcuts, enabled: [] });
  const ucm = md.utils.lib.ucmicro;
  const ZPCc = new RegExp([ucm.Z.source, ucm.P.source, ucm.Cc.source].join("|"));
  md.renderer.rules.emoji = (tokens, idx) => tokens[idx].content;
  md.core.ruler.after("linkify", "emoji", (state: StateCore) => {
    const Tok = state.Token as unknown as TokenCtor;
    replaceText(state, (token, autolinked) => {
      if (autolinked || !opts.scanRE.test(token.content)) return null;
      const text = token.content;
      const nodes: Token[] = [];
      let last = 0;
      text.replace(opts.replaceRE, (match: string, offset: number, src: string) => {
        let name: string;
        if (Object.hasOwn(opts.shortcuts, match)) {
          name = opts.shortcuts[match];
          // no letters around a shortcut (no ":/" in "http://")
          if (offset > 0 && !ZPCc.test(src[offset - 1])) return match;
          if (offset + match.length < src.length && !ZPCc.test(src[offset + match.length])) return match;
        } else name = match.slice(1, -1);
        if (offset > last) {
          const t = new Tok("text", "", 0);
          t.content = text.slice(last, offset);
          nodes.push(t);
        }
        const e = new Tok("emoji", "", 0);
        e.markup = name;
        e.content = opts.defs[name];
        nodes.push(e);
        last = offset + match.length;
        return match;
      });
      if (!nodes.length) return null;
      if (last < text.length) {
        const t = new Tok("text", "", 0);
        t.content = text.slice(last);
        nodes.push(t);
      }
      return nodes;
    });
  });
}

/**
 * The text part of markdown-it-abbr (definitions `*[HTML]: …` stay with the plugin): marks the
 * defined abbreviations in the text, in one pass.
 */
export function abbrLinear(md: MD) {
  const escapeRE = md.utils.escapeRE;
  const OTHER = " \r\n$+<=>^`|~";
  const P = md.utils.lib.ucmicro.P.source;
  const Z = md.utils.lib.ucmicro.Z.source;
  md.core.ruler.at("abbr_replace", (state: StateCore) => {
    const defs = (state.env as { abbreviations?: Record<string, string> }).abbreviations;
    if (!defs) return;
    const Tok = state.Token as unknown as TokenCtor;
    const keys = Object.keys(defs)
      .map((x) => x.slice(1))
      .sort((a, b) => b.length - a.length)
      .map(escapeRE)
      .join("|");
    const simple = new RegExp(`(?:${keys})`);
    const edge = `|${P}|${Z}|[${OTHER.split("").map(escapeRE).join("")}]`;
    const reg = new RegExp(`(^${edge})(${keys})($${edge})`, "g");
    replaceText(state, (token) => {
      const text = token.content;
      if (!simple.test(text)) return null;
      const nodes: Token[] = [];
      let pos = 0;
      reg.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = reg.exec(text))) {
        if (m.index > 0 || m[1].length > 0) {
          const t = new Tok("text", "", 0);
          t.content = text.slice(pos, m.index + m[1].length);
          nodes.push(t);
        }
        const o = new Tok("abbr_open", "abbr", 1);
        o.attrs = [["title", defs[`:${m[2]}`]]];
        const t = new Tok("text", "", 0);
        t.content = m[2];
        nodes.push(o, t, new Tok("abbr_close", "abbr", -1));
        reg.lastIndex -= m[3].length;
        pos = reg.lastIndex;
      }
      if (!nodes.length) return null;
      if (pos < text.length) {
        const t = new Tok("text", "", 0);
        t.content = text.slice(pos);
        nodes.push(t);
      }
      return nodes;
    });
  });
}
