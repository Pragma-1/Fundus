import { api } from "@/lib/api";
import { addClient, clientCount, removeClient, subscribe } from "@/lib/events";
import { LIMITS } from "@/lib/config";
import { HttpError } from "@/lib/validate";
import { levelOf } from "@/lib/access";
export const dynamic = "force-dynamic";

// Server-Sent Events: pushes "page created/updated/deleted" so open pages refresh live.
// Per address (when a trusted proxy names it) and per account; readers without an account share
// two thirds of the connections, so without a proxy in front, anonymous visitors can't take the
// live updates away from the people who are signed in.
const perKey = new Map<string, number>();
let anonymous = 0;
const ANON_SHARE = Math.floor((LIMITS.maxSseClients * 2) / 3);

export const GET = api(
  "public",
  async ({ req, ip, user }) => {
    const level = levelOf(user);
    if (clientCount() >= LIMITS.maxSseClients || (!user && anonymous >= ANON_SHARE))
      throw new HttpError(503, "Too many live connections.");
    const keys = [...(ip ? [`ip:${ip}`] : []), ...(user ? [`user:${user.id}`] : [])];
    if (keys.some((k) => (perKey.get(k) ?? 0) >= 12)) throw new HttpError(429, "Too many live connections.");
    for (const k of keys) perKey.set(k, (perKey.get(k) ?? 0) + 1);
    if (!user) anonymous++;
    const enc = new TextEncoder();
    let cleanup = () => {};
    const stream = new ReadableStream({
      start(controller) {
        addClient();
        const send = (s: string) => {
          try {
            controller.enqueue(enc.encode(s));
          } catch {
            cleanup();
          }
        };
        // only what this reader may see; the level is fixed for the connection, so a connection
        // ends after a while and the browser reconnects with the current level (role changes)
        const off = subscribe((e) => {
          if (e.access <= level)
            send(
              `event: wiki\ndata: ${JSON.stringify({ type: e.type, slug: e.slug, rev: "rev" in e ? e.rev : undefined })}\n\n`,
            );
        });
        const beat = setInterval(() => send(": keep-alive\n\n"), 25_000);
        const life = setTimeout(() => cleanup(), 10 * 60_000);
        let done = false;
        cleanup = () => {
          if (done) return;
          done = true;
          clearInterval(beat);
          clearTimeout(life);
          off();
          removeClient();
          for (const k of keys) {
            const n = (perKey.get(k) ?? 1) - 1;
            if (n > 0) perKey.set(k, n);
            else perKey.delete(k);
          }
          if (!user) anonymous = Math.max(0, anonymous - 1);
          try {
            controller.close();
          } catch {
            /* closed */
          }
        };
        req.signal.addEventListener("abort", cleanup);
        send("retry: 3000\n\n: connected\n\n");
      },
      cancel() {
        cleanup();
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  },
  { readGate: true },
);
