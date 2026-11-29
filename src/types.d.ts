declare module "markdown-it-footnote";
declare module "markdown-it-deflist";
declare module "markdown-it-abbr";
declare module "markdown-it-sub";
declare module "markdown-it-sup";
declare module "markdown-it-mark";
declare module "markdown-it-ins";
declare module "markdown-it-emoji/lib/normalize_opts.mjs" {
  const normalize: (o: {
    defs: Record<string, string>;
    shortcuts: Record<string, string | string[]>;
    enabled: string[];
  }) => {
    defs: Record<string, string>;
    shortcuts: Record<string, string>;
    scanRE: RegExp;
    replaceRE: RegExp;
  };
  export default normalize;
}
declare module "markdown-it-emoji/lib/data/full.mjs" {
  const defs: Record<string, string>;
  export default defs;
}
declare module "markdown-it-emoji/lib/data/shortcuts.mjs" {
  const shortcuts: Record<string, string | string[]>;
  export default shortcuts;
}
