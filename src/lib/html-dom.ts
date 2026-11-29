import { parse, parseFragment, serialize, type DefaultTreeAdapterTypes as T } from "parse5";

/*
 * A few helpers over parse5's tree (a spec-compliant HTML parser: it builds the same tree a browser
 * would, but never runs, loads or fetches anything). Used by the HTML export and the HTML import.
 */

export type El = T.Element;
export type Node = T.ChildNode;
export type Parent = T.ParentNode;
export type Text = T.TextNode;

export const parseDocument = (html: string) => parse(html, { scriptingEnabled: false });
export const parseHtmlFragment = (html: string) => parseFragment(html);
export const serializeNode = (n: Parent) => serialize(n);

export const isEl = (n: Node | Parent): n is El => "tagName" in n && typeof (n as El).tagName === "string";
export const isText = (n: Node): n is Text => n.nodeName === "#text";

export function attr(el: El, name: string): string | null {
  for (const a of el.attrs) if (a.name === name && !a.namespace) return a.value;
  return null;
}
export function setAttr(el: El, name: string, value: string) {
  const a = el.attrs.find((x) => x.name === name && !x.namespace);
  if (a) a.value = value;
  else el.attrs.push({ name, value });
}
export const classes = (el: El) => new Set((attr(el, "class") ?? "").split(/\s+/).filter(Boolean));
export const hasClass = (el: El, c: string) => classes(el).has(c);

/** Children of an element (a <template>'s content counts as none: it is never shown). */
export const kids = (p: Parent): Node[] => ("childNodes" in p ? (p.childNodes as Node[]) : []);

/** All elements below `root` in document order, iteratively (no recursion: deep trees can't overflow the stack). */
export function* elements(root: Parent): Generator<El> {
  const stack: Node[] = [...kids(root)].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (!isEl(n)) continue;
    yield n;
    if (n.tagName === "template") continue;
    for (let i = n.childNodes.length - 1; i >= 0; i--) stack.push(n.childNodes[i] as Node);
  }
}

export function find(root: Parent, pred: (e: El) => boolean): El | null {
  for (const e of elements(root)) if (pred(e)) return e;
  return null;
}
export const findAll = (root: Parent, pred: (e: El) => boolean): El[] => [...elements(root)].filter(pred);

/** The text inside a node, as a browser's textContent (iterative). */
export function textOf(root: Node | Parent): string {
  if (isText(root as Node)) return (root as Text).value;
  let out = "";
  const stack: Node[] = [...kids(root as Parent)].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (isText(n)) out += n.value;
    else if (isEl(n) && n.tagName !== "template")
      for (let i = n.childNodes.length - 1; i >= 0; i--) stack.push(n.childNodes[i] as Node);
  }
  return out;
}

export function remove(n: Node) {
  const p = n.parentNode;
  if (!p) return;
  const i = p.childNodes.indexOf(n);
  if (i >= 0) p.childNodes.splice(i, 1);
  n.parentNode = null;
}

/** Puts `next` (parsed HTML) where `old` was. */
export function replaceWithHtml(old: Node, html: string) {
  const p = old.parentNode;
  if (!p) return;
  const frag = parseFragment(html);
  const i = p.childNodes.indexOf(old);
  for (const n of frag.childNodes) n.parentNode = p;
  p.childNodes.splice(i, 1, ...frag.childNodes);
  old.parentNode = null;
}

export const escHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
