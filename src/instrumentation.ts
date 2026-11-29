export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  (await import("./lib/process-safety")).installSafetyNet();
  const { loadMasterKey } = await import("./lib/crypto");
  loadMasterKey(); // fail fast on a bad key instead of at first login
  // database schema first (waits for PostgreSQL to accept connections)
  const { ready } = await import("./lib/db");
  await ready();
  const { syncSystemPages } = await import("./lib/seed");
  const { getSettings } = await import("./lib/settings");
  // built-in pages follow the wiki's default language while nobody has edited them
  await syncSystemPages((await getSettings()).language);
  const { startRetentionJob } = await import("./lib/retention");
  startRetentionJob(); // GDPR storage limitation for logs, IPs, sessions; 30-day trash
  const { startBackupJob } = await import("./lib/backup");
  startBackupJob(); // scheduled encrypted backups (Settings → Backups)
  const { ensureSetupToken } = await import("./lib/auth");
  const token = await ensureSetupToken();
  if (token) {
    console.log("\n[fundus] No administrator exists yet.");
    console.log(`[fundus] Open /setup and enter this one-time setup token: ${token}\n`);
  }
}
