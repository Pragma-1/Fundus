import { decrypt, encrypt } from "./crypto";
import { one, run, sql } from "./db";
import { HttpError } from "./validate";

/*
 * The DeepL API (https://developers.deepl.com). Only text that is to be translated is sent:
 * paragraph texts with placeholders (see md-translate.ts) and page titles — never addresses,
 * accounts or anything else. The key is stored encrypted, outside the regular settings, and never
 * leaves the server again.
 *
 * Free keys end in ":fx" and go to api-free.deepl.com. WIKI_DEEPL_API_URL replaces the address for
 * tests (https, or http on 127.0.0.1 only).
 */

const KEY = "deepl_key_enc"; // not part of SETTING_DEFS: the settings API can never return it
const AAD = "deepl:key";

export type DeeplKind = "free" | "pro";
export const keyKind = (key: string): DeeplKind => (key.endsWith(":fx") ? "free" : "pro");

/** Looks like a DeepL key (a UUID, ":fx" for free ones); nothing else is ever sent as one. */
export const validKey = (k: string) => /^[A-Za-z0-9-]{20,100}(?::fx)?$/.test(k);

export async function setDeeplKey(plain: string | null) {
  if (plain === null) {
    await run(sql`DELETE FROM settings WHERE key = ${KEY}`);
    return;
  }
  await run(
    sql`INSERT INTO settings(key, value) VALUES (${KEY}, ${JSON.stringify(encrypt(plain, AAD))})
        ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  );
}

export async function deeplKey(): Promise<string | null> {
  const r = await one<{ value: string }>(sql`SELECT value FROM settings WHERE key = ${KEY}`);
  if (!r) return null;
  try {
    return decrypt(JSON.parse(r.value) as string, AAD);
  } catch {
    return null; // made with another master key
  }
}

function base(key: string): string {
  const own = process.env.WIKI_DEEPL_API_URL?.replace(/\/+$/, "");
  if (own) {
    const u = new URL(own);
    if (!(u.protocol === "https:" || (u.protocol === "http:" && u.hostname === "127.0.0.1")))
      throw new Error("WIKI_DEEPL_API_URL must be https (or http on 127.0.0.1).");
    return own;
  }
  return keyKind(key) === "free" ? "https://api-free.deepl.com" : "https://api.deepl.com";
}

/** What went wrong, for the status in the settings (and whether trying again later helps). */
export class DeeplError extends Error {
  constructor(
    message: string,
    /** "key": the key is refused; "quota": the month's characters are used up; "later": try again */
    readonly kind: "key" | "quota" | "later" | "request",
  ) {
    super(message);
  }
}

const MAX_RESPONSE = 4 * 1024 * 1024;

/** The answer's body, refused beyond MAX_RESPONSE bytes without reading the rest. */
async function readCapped(res: Response): Promise<string> {
  const tooLarge = () => new DeeplError("DeepL’s answer is too large.", "later");
  if (Number(res.headers.get("content-length") ?? 0) > MAX_RESPONSE) {
    await res.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      parts.push(value);
    }
  } catch (e) {
    if (e instanceof DeeplError) throw e;
    throw new DeeplError("DeepL can’t be reached.", "later");
  }
  return Buffer.concat(parts).toString("utf8");
}

async function call(key: string, path: string, body?: unknown): Promise<unknown> {
  const url = `${base(key)}${path}`; // a wrong test address is a setup error, not "unreachable"
  let res: Response;
  try {
    res = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `DeepL-Auth-Key ${key}`,
        "user-agent": "Fundus",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new DeeplError("DeepL can’t be reached.", "later");
  }
  const text = await readCapped(res);
  if (res.status === 403 || res.status === 401) throw new DeeplError("DeepL refused the API key.", "key");
  if (res.status === 456) throw new DeeplError("The DeepL quota for this month is used up.", "quota");
  if (res.status === 429 || res.status === 529 || res.status >= 500)
    throw new DeeplError("DeepL is busy. Try again in a moment.", "later");
  if (res.status !== 200) throw new DeeplError(`DeepL refused the request (${res.status}).`, "request");
  try {
    return JSON.parse(text);
  } catch {
    throw new DeeplError("DeepL’s answer can’t be read.", "later");
  }
}

/** Characters used and allowed this billing period. */
export async function deeplUsage(key: string): Promise<{ used: number; limit: number }> {
  const r = (await call(key, "/v2/usage")) as { character_count?: unknown; character_limit?: unknown };
  const used = Number(r?.character_count),
    limit = Number(r?.character_limit);
  if (!Number.isFinite(used) || !Number.isFinite(limit)) throw new DeeplError("DeepL’s answer can’t be read.", "later");
  return { used, limit };
}

/** The interface languages a page can be translated into, as DeepL names them. */
const TARGET: Record<"de" | "en", string> = { de: "DE", en: "EN-GB" };

const MAX_TEXTS = 50;
const MAX_BYTES = 100 * 1024; // DeepL takes 128 KiB per request (the rest: options and context)

/** Whether one text fits into a request at all (a longer paragraph stays in the original). */
export const fitsRequest = (text: string) => Buffer.byteLength(JSON.stringify(text)) + 1 <= MAX_BYTES;

/**
 * Translates XML texts (see md-translate.ts) in as few requests as fit. Returns the translations in
 * the same order and the language DeepL saw in each (lower case, two letters).
 */
export async function deeplTranslate(
  key: string,
  texts: string[],
  opts: { source: string | null; target: "de" | "en"; context?: string },
): Promise<{ texts: string[]; detected: string[] }> {
  const out: string[] = [];
  const detected: string[] = [];
  let i = 0;
  while (i < texts.length) {
    const batch: string[] = [];
    let bytes = 0;
    while (i < texts.length && batch.length < MAX_TEXTS) {
      const b = Buffer.byteLength(JSON.stringify(texts[i])) + 1; // as it goes over the wire (quotes escaped)
      if (batch.length && bytes + b > MAX_BYTES) break;
      if (b > MAX_BYTES) throw new HttpError(400, "A paragraph is too long to be translated.");
      batch.push(texts[i++]);
      bytes += b;
    }
    const r = (await call(key, "/v2/translate", {
      text: batch,
      target_lang: TARGET[opts.target],
      ...(opts.source ? { source_lang: opts.source.toUpperCase() } : {}),
      ...(opts.context ? { context: opts.context.slice(0, 2000) } : {}),
      tag_handling: "xml",
      outline_detection: false,
      non_splitting_tags: ["t", "x"],
      split_sentences: "nonewlines",
      preserve_formatting: true,
    })) as { translations?: { text?: unknown; detected_source_language?: unknown }[] };
    const tr = r?.translations;
    if (!Array.isArray(tr) || tr.length !== batch.length || tr.some((x) => typeof x?.text !== "string"))
      throw new DeeplError("DeepL’s answer can’t be read.", "later");
    for (const x of tr) {
      out.push(x.text as string);
      const d =
        typeof x.detected_source_language === "string" ? x.detected_source_language.toLowerCase().slice(0, 2) : "";
      detected.push(/^[a-z]{2}$/.test(d) ? d : "");
    }
  }
  return { texts: out, detected };
}
