// npm's "prepare" step: points git at scripts/hooks, so Trivy checks every push (see
// scripts/hooks/pre-push). Does nothing outside a git checkout of this repository, without git, or
// when the checkout already uses other hooks (it says so then).
import { execFileSync } from "node:child_process";
import { chmodSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

let top;
try {
  top = git("rev-parse", "--show-toplevel");
} catch {
  process.exit(0); // no git, or not a checkout (an unpacked archive, the image build)
}
if (path.relative(path.resolve(top), root) !== "") process.exit(0);

let current = "";
try {
  current = git("config", "--get", "core.hooksPath");
} catch {
  /* not set */
}
if (current && current.replace(/[\\/]+$/, "") !== "scripts/hooks") {
  console.log(
    `Git hooks: this checkout uses ${current}, so the Trivy check before pushing (scripts/hooks/pre-push) is not on.`,
  );
  process.exit(0);
}
if (!current) git("config", "core.hooksPath", "scripts/hooks");
try {
  chmodSync(path.join(root, "scripts", "hooks", "pre-push"), 0o755);
} catch {
  /* Windows: git runs it through its own sh */
}
