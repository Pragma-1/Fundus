// A stand-in for the DeepL API on 127.0.0.1 (the server is pointed at it with WIKI_DEEPL_API_URL).
// It "translates" by putting the target language in front of every word outside the tags
// ("Hallo" → "EnHallo"), recognises German by a few common words, and records every request, so a
// test can see exactly what would have left the server.
import { createServer } from "node:http";

export const PRO_KEY = "0b9f2c71-6d4e-4f55-9a3e-2f1d8c7b6a50";
export const FREE_KEY = "5c1e8a42-3b7d-4e2a-8f61-9d0c4b3a2e17:fx";

const prefix = (target) => (target === "DE" ? "De" : "En");
export const fakeTranslate = (text, target) =>
  text
    .split(/(<[^>]+>)/)
    .map((part, i) =>
      i % 2 ? part : part.replace(/&[a-z]+;|&#\d+;|(\p{L}+)/gu, (m, w) => (w ? prefix(target) + w : m)),
    )
    .join("");

export async function startDeeplMock() {
  const mock = {
    url: "",
    /** every request: path, Authorization header, JSON body */
    seen: [],
    /** "ok", or how DeepL fails: "quota" (456), "busy" (503), "key" (403), "huge" (a 6 MB answer) */
    mode: "ok",
    keys: new Set([PRO_KEY, FREE_KEY]),
    /** every text sent to /v2/translate */
    texts: () => mock.seen.filter((r) => r.path === "/v2/translate").flatMap((r) => r.body.text),
    close: () => new Promise((r) => server.close(() => r())),
  };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        return void res.writeHead(400).end();
      }
      const auth = String(req.headers.authorization ?? "");
      mock.seen.push({ path: req.url ?? "", auth, body });
      const key = auth.startsWith("DeepL-Auth-Key ") ? auth.slice(15) : "";
      if (mock.mode === "key" || !mock.keys.has(key)) return void res.writeHead(403).end();
      if (mock.mode === "quota") return void res.writeHead(456).end();
      if (mock.mode === "busy") return void res.writeHead(503).end();
      if (mock.mode === "huge") {
        // an answer far beyond what the wiki reads (sent in pieces, without a length)
        res.writeHead(200, { "content-type": "application/json" });
        const piece = "x".repeat(64 * 1024);
        let n = 0;
        const more = () => {
          while (n < 100) {
            n++;
            if (!res.write(piece)) return void res.once("drain", more);
          }
          res.end();
        };
        res.on("error", () => {});
        return void more();
      }
      res.setHeader("content-type", "application/json");
      if (req.url === "/v2/usage" && req.method === "GET")
        return void res.end(JSON.stringify({ character_count: 1234, character_limit: 500000 }));
      if (req.url === "/v2/translate" && req.method === "POST" && body && Array.isArray(body.text)) {
        const target = String(body.target_lang);
        return void res.end(
          JSON.stringify({
            translations: body.text.map((t) => ({
              text: fakeTranslate(String(t), target),
              detected_source_language: /\b(der|die|das|und|ist|ein)\b/i.test(String(t)) ? "DE" : "EN",
            })),
          }),
        );
      }
      res.writeHead(404).end();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  mock.url = `http://127.0.0.1:${server.address().port}`;
  return mock;
}
