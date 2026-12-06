import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const API = path.join(import.meta.dirname, "../src/app/api");

/** Every API route on disk, as /api/… with its [segments]. */
function routes(dir = API, prefix = "/api"): string[] {
  const out: string[] = [];
  for (const f of readdirSync(dir)) {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) out.push(...routes(p, `${prefix}/${f}`));
    else if (f === "route.ts") out.push(prefix);
  }
  return out;
}

describe("the attack battery covers every route", () => {
  it("lists each API route once (the live stream and sign-out excepted)", () => {
    const src = readFileSync(path.join(import.meta.dirname, "attack.mjs"), "utf8");
    const list = /const ROUTES = \[([^\]]*)\]/.exec(src)![1];
    const swept = [...list.matchAll(/"([^"]+)"/g)].map((m) =>
      m[1]
        .replace(/\?.*$/, "")
        .split("/")
        .map((seg, i, all) => {
          const parent = all[i - 1];
          if (parent === "folders") return "[folder]";
          if (seg === "999999" && /^[0-9a-f]{32}$/.test(parent)) return "[id]";
          if (seg === "999999")
            return {
              devices: "[id]",
              sso: "[id]",
              media: "[id]",
              shares: "[id]",
              trash: "[id]",
              users: "[id]",
              pages: "[pageId]",
            }[parent]!;
          if (seg === "00000000-000000-000000") return "[id]";
          if (seg === "no-such-page-x") return "[slug]";
          if (parent === "sso" && seg === "nope") return "[provider]";
          if (parent === "legal") return "[key]";
          if (parent === "translations") return "[lang]";
          return seg;
        })
        .join("/"),
    );
    const fixed = swept.map((r) => r.replace("/backups/[id]/users/[id]", "/backups/[id]/users/[userId]"));
    expect(new Set(fixed).size).toBe(fixed.length);
    expect(fixed.sort()).toEqual(
      routes()
        .filter((r) => r !== "/api/events" && r !== "/api/auth/logout")
        .sort(),
    );
  });
});
