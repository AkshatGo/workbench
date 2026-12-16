// Launches the built desktop app on a throwaway repo, captures the window and checks it rendered.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "..");
const repo = path.join(mkdtempSync(path.join(tmpdir(), "wb-smoke-")), "next-rag");
cpSync(path.resolve(app, "../../fixtures/next-rag"), repo, { recursive: true });
const g = (...a) => execFileSync("git", ["-c", "user.name=s", "-c", "user.email=s@s", ...a], { cwd: repo });
g("init", "-q");
g("add", "-A");
g("commit", "-qm", "init");

const electron = createRequire(import.meta.url)("electron");
const out = path.join(tmpdir(), `wb-smoke-${Date.now()}.png`);
const env = { ...process.env, WORKBENCH_SCREENSHOT: out, WORKBENCH_NO_SANDBOX: "1" };
delete env.NODE_OPTIONS;
const r = spawnSync(electron, [app, repo, "--no-sandbox"], { env, stdio: "inherit", timeout: 90_000 });
if (!existsSync(out) || statSync(out).size < 20_000) {
  console.error(`smoke test failed: no screenshot (exit ${r.status})`);
  process.exit(1);
}
console.log(`smoke test passed: ${out} (${statSync(out).size} bytes)`);
