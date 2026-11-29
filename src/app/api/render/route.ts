import { api, json } from "@/lib/api";
import { LIMITS } from "@/lib/config";
import { renderMarkdown } from "@/lib/markdown";
import { consume } from "@/lib/rate-limit";
import { HttpError, str } from "@/lib/validate";
import { getSettings, renderSettings } from "@/lib/settings";
export const dynamic = "force-dynamic";

// Each person may spend this much rendering time per minute: a huge, deliberately complex page
// takes a few seconds to render, and a preview is asked for on every pause in typing.
const BUDGET_MS = 15_000;
const spent = new Map<number, { from: number; ms: number }>();

// Live preview. Rendering happens on the server with the same sanitiser as published pages.
export const POST = api("editor", async ({ body, user, lang }) => {
  if (!(await consume(`render:${user!.id}`, 90, 60))) throw new HttpError(429, "Slow down a little.");
  const now = Date.now();
  let b0 = spent.get(user!.id);
  if (!b0 || now - b0.from > 60_000) spent.set(user!.id, (b0 = { from: now, ms: 0 }));
  if (b0.ms > BUDGET_MS) throw new HttpError(429, "Slow down a little.");
  if (spent.size > 10_000) for (const [k, v] of spent) if (now - v.from > 60_000) spent.delete(k);
  const b = await body(LIMITS.pageBytes + 8192);
  const t0 = performance.now();
  const out = renderMarkdown(str(b.content, "Content", { max: LIMITS.pageBytes, optional: true, trim: false }), {
    lang,
    ...renderSettings(await getSettings()),
  });
  b0.ms += performance.now() - t0;
  return json(out);
});
