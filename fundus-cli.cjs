// Emergency tool, run inside the container — for when nobody who could help can sign in:
//   docker exec fundus node fundus-cli.cjs locked
//   docker exec fundus node fundus-cli.cjs unlock <username|e-mail>
//   docker exec fundus node fundus-cli.cjs unlock --all
//   docker exec fundus node fundus-cli.cjs reset-password <username|e-mail>   (prints a reset link)
//   docker exec fundus node fundus-cli.cjs reset-2fa <username|e-mail>
// Uses the same database connection settings as the wiki (WIKI_DB_* or WIKI_DATABASE_URL).
// All values are bound parameters; the argument is never part of the SQL text. Every change is
// written to the security log, marked "(command line)".
"use strict";
const fs = require("node:fs");
const { createHash, randomBytes } = require("node:crypto");
const { Client } = require("pg");

const USAGE =
  "Usage: node fundus-cli.cjs locked | unlock <username|e-mail> | unlock --all\n" +
  "                          | reset-password <username|e-mail> | reset-2fa <username|e-mail>";
const BASE_URL = (process.env.WIKI_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
const RESET_TTL = 30 * 60; // like a reset link by e-mail

const fileOr = (v, f) => (f ? fs.readFileSync(f, "utf8").trim() : v);
const ssl = (process.env.WIKI_DB_SSL || "off").toLowerCase();
if (!["off", "require", "verify"].includes(ssl)) {
  console.error("[fundus] WIKI_DB_SSL must be off, require or verify");
  process.exit(1);
}
// exactly like the wiki itself (src/lib/db.ts): WIKI_DB_SSL applies to WIKI_DATABASE_URL too
const client = new Client({
  ...(process.env.WIKI_DATABASE_URL
    ? { connectionString: process.env.WIKI_DATABASE_URL }
    : {
        host: process.env.WIKI_DB_HOST || "db",
        port: Number(process.env.WIKI_DB_PORT || 5432),
        database: process.env.WIKI_DB_NAME || "fundus",
        user: process.env.WIKI_DB_USER || "fundus",
        password: fileOr(process.env.WIKI_DB_PASSWORD, process.env.WIKI_DB_PASSWORD_FILE),
      }),
  ssl: ssl === "off" ? false : ssl === "require" ? { rejectUnauthorized: false } : { rejectUnauthorized: true },
  connectionTimeoutMillis: 10_000,
});

async function main() {
  const [cmd, arg, extra] = process.argv.slice(2);
  const withName = ["unlock", "reset-password", "reset-2fa"];
  if (
    !(cmd === "locked" || (withName.includes(cmd) && arg)) ||
    extra !== undefined ||
    (arg === "--all" && cmd !== "unlock")
  ) {
    console.log(USAGE);
    process.exit(cmd ? 1 : 0);
  }
  await client.connect();
  const now = Math.floor(Date.now() / 1000);
  const audit = (event, detail, target) =>
    client.query(
      "INSERT INTO audit_log(ts, user_id, event, ip, detail, target_id) VALUES ($1, NULL, $2, NULL, $3, $4)",
      [now, event, `${detail} (command line)`, target ?? null],
    );
  const account = async () => {
    const { rows } = await client.query(
      "SELECT id, username, email, disabled FROM users WHERE lower(username) = lower($1) OR lower(email) = lower($1) LIMIT 1",
      [arg],
    );
    if (!rows[0]) {
      console.error(`No account "${arg}".`);
      process.exitCode = 1;
    }
    return rows[0];
  };
  const inTx = async (fn) => {
    await client.query("BEGIN");
    try {
      await fn();
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    }
  };
  if (cmd === "locked") {
    const { rows } = await client.query(
      "SELECT l.key, l.locked_until, u.username FROM lockouts l LEFT JOIN users u ON u.id = l.user_id WHERE l.locked_until > $1",
      [now],
    );
    if (!rows.length) console.log("No active lock-outs.");
    for (const r of rows)
      console.log(
        `${r.username ?? r.key.replace(/^fail:id:/, "(unknown name) ")}  locked until ${new Date(Number(r.locked_until) * 1000).toISOString()}`,
      );
  } else if (arg === "--all") {
    const r = await client.query("DELETE FROM lockouts");
    await audit("admin.unlock", "all lock-outs lifted");
    console.log(`Lifted ${r.rowCount} lock-out entr${r.rowCount === 1 ? "y" : "ies"}.`);
  } else if (cmd === "unlock") {
    const u = await account();
    if (!u) return;
    await client.query("DELETE FROM lockouts WHERE user_id = $1 OR key = ANY($2::text[])", [
      u.id,
      [`fail:u:${u.id}`, `fail:id:${u.username.toLowerCase()}`, `fail:id:${u.email.toLowerCase()}`],
    ]);
    await audit("admin.unlock", u.username, u.id);
    console.log(`${u.username} can sign in again.`);
  } else if (cmd === "reset-password") {
    // The same single-use link the e-mail would carry; the wiki itself checks the new password
    // against the policy and hashes it. Works even without e-mail and with password reset switched off.
    const u = await account();
    if (!u) return;
    if (u.disabled) {
      console.error(`${u.username} is disabled. Enable the account first.`);
      process.exitCode = 1;
      return;
    }
    const token = randomBytes(32).toString("base64url");
    await inTx(async () => {
      await client.query("DELETE FROM reset_tokens WHERE user_id = $1", [u.id]); // only the newest link works
      await client.query("INSERT INTO reset_tokens(token_hash, user_id, expires_at) VALUES ($1, $2, $3)", [
        createHash("sha256").update(token).digest("hex"),
        u.id,
        now + RESET_TTL,
      ]);
      await audit("reset.requested", u.username, u.id);
    });
    console.log(`Open this link within 30 minutes to choose a new password for ${u.username}:`);
    console.log(`${BASE_URL}/reset#token=${token}`);
    console.log("Two-factor authentication stays on; use reset-2fa if the authenticator is lost too.");
  } else {
    // exactly what "Reset 2FA" under Settings → People does
    const u = await account();
    if (!u) return;
    await inTx(async () => {
      await client.query("DELETE FROM totp_devices WHERE user_id = $1", [u.id]);
      await client.query(
        "UPDATE users SET totp_enabled = 0, totp_pending_enc = NULL, recovery_hashes = '[]' WHERE id = $1",
        [u.id],
      );
      await client.query("DELETE FROM sessions WHERE user_id = $1", [u.id]);
      await audit("admin.2fa_reset", u.username, u.id);
    });
    console.log(`Two-factor authentication of ${u.username} is reset and their sessions are ended.`);
    console.log("If their role requires it, they set it up again right after signing in.");
  }
}

main()
  .catch((e) => {
    console.error(`[fundus] ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => client.end().catch(() => {}));
