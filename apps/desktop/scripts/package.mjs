// Packages the desktop app into installers with electron-builder.
//
//   npm run package -w @workbench/desktop            installers for this OS (dmg/zip, nsis, AppImage/deb)
//   npm run package -w @workbench/desktop -- --dir   unpacked app only, for a quick local check
//   ... -- --publish                                 also upload to a draft GitHub Release (CI on a v* tag);
//                                                    you publish the draft once the installers check out
//
// The bundle in dist/ already holds our own code. Only the externals (wasm grammars, the agent
// SDK with its native CLI, knip, jscpd, electron-updater) are installed into a clean stage folder,
// pinned to the versions the tests ran against. Each OS builds its own installer, because those
// packages ship per-platform binaries.
//
// Signing is read from the environment and skipped when absent:
//   macOS   CSC_LINK + CSC_KEY_PASSWORD (Developer ID), APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID (notarize)
//   Windows CSC_LINK + CSC_KEY_PASSWORD (PFX) or AZURE_* for Azure Trusted Signing (WB_AZURE_ENDPOINT, WB_AZURE_ACCOUNT, WB_AZURE_PROFILE)
// WB_RELEASES_REPO (owner/name) is where installers and the update feed live; default AkshatGo/workbench.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(root, "../..");
const args = new Set(process.argv.slice(2));
const dirOnly = args.has("--dir");
const publish = args.has("--publish") ? "always" : "never";

export const EXTERNALS = [
  "web-tree-sitter",
  "tree-sitter-javascript",
  "tree-sitter-python",
  "tree-sitter-typescript",
  "@anthropic-ai/claude-agent-sdk",
  "knip",
  "jscpd",
  "electron-updater",
];

const require = createRequire(path.join(repoRoot, "package.json"));
const versionOf = (name) => JSON.parse(readFileSync(path.join(repoRoot, "node_modules", name, "package.json"), "utf8")).version;
const desktop = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

const [owner, repo] = (process.env.WB_RELEASES_REPO ?? "AkshatGo/workbench").split("/");
const homepage = `https://github.com/${owner}/${repo}`;
// Linux packages need a maintainer with an email; WB_MAINTAINER="Name <email>" overrides the GitHub no-reply default.
const maintainer = process.env.WB_MAINTAINER ?? `${owner} <${owner}@users.noreply.github.com>`;
const [, maintainerName, maintainerEmail] = /^(.*?)\s*<(.+)>$/.exec(maintainer) ?? [, maintainer, undefined];

const step = (msg) => console.log(`\n— ${msg}`);
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

// CI passes unset secrets as empty strings; electron-builder would read those as "sign with nothing".
for (const k of ["CSC_LINK", "CSC_KEY_PASSWORD", "WIN_CSC_LINK", "APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID",
  "AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET", "WB_AZURE_ENDPOINT", "WB_AZURE_ACCOUNT", "WB_AZURE_PROFILE", "WB_CRASH_URL",
  "WB_SERVER_URL", "WB_LICENCE_PUBLIC_KEY", "WB_SUPPORT_URL"]) {
  if (process.env[k] === "") delete process.env[k];
}

step("build");
execFileSync(process.execPath, [path.join(root, "scripts/build.mjs")], { stdio: "inherit", cwd: root });

step("stage");
const stage = path.join(root, ".stage");
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync(path.join(root, "dist"), path.join(stage, "dist"), {
  recursive: true,
  filter: (src) => !src.endsWith(".map"), // source maps stay out of the installer
});
const dependencies = Object.fromEntries(EXTERNALS.map((n) => [n, versionOf(n)]));
writeFileSync(
  path.join(stage, "package.json"),
  JSON.stringify(
    {
      name: "workbench",
      productName: "Workbench",
      version: desktop.version,
      description: "Build with AI agents and understand every step.",
      author: { name: maintainerName, email: maintainerEmail },
      homepage,
      desktopName: "workbench.desktop",
      license: "UNLICENSED",
      type: "module",
      main: "dist/main.mjs",
      dependencies,
    },
    null,
    2,
  ),
);
// Grammars ship prebuilt wasm, so install scripts (node-gyp) are not needed.
execFileSync(npm, ["install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"], {
  cwd: stage,
  stdio: "inherit",
  shell: process.platform === "win32",
});

// The grammar packages carry C sources and native prebuilds; the app only loads their wasm.
for (const g of ["tree-sitter-javascript", "tree-sitter-python", "tree-sitter-typescript"]) {
  const dir = path.join(stage, "node_modules", g);
  for (const entry of readdirSync(dir)) {
    if (entry === "package.json" || entry.endsWith(".wasm") || /^licen[cs]e/i.test(entry)) continue;
    rmSync(path.join(dir, entry), { recursive: true, force: true });
  }
}

step("package");
const signed = {
  mac: Boolean(process.env.CSC_LINK || process.env.CSC_NAME),
  notarize: Boolean(process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID),
  winPfx: Boolean(process.env.CSC_LINK || process.env.WIN_CSC_LINK),
  winAzure: Boolean(process.env.WB_AZURE_ENDPOINT && process.env.WB_AZURE_ACCOUNT && process.env.WB_AZURE_PROFILE),
};
if (!signed.mac && !signed.winPfx && !signed.winAzure) {
  console.log("No signing certificate set: this build is unsigned. macOS Gatekeeper and Windows SmartScreen will warn.");
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
}

const config = {
  appId: "dev.workbench.app",
  productName: "Workbench",
  copyright: `© ${new Date().getFullYear()} Workbench`,
  directories: { app: stage, output: path.join(root, "release"), buildResources: path.join(root, "build") },
  electronVersion: versionOf("electron"),
  // Agents and analyzers run as child processes and read files from disk, so the app stays unpacked.
  asar: false,
  npmRebuild: false,
  files: ["dist/**", "node_modules/**", "package.json"],
  artifactName: "Workbench-${version}-${os}-${arch}.${ext}",
  publish: [{ provider: "github", owner, repo, releaseType: "draft" }],
  mac: {
    category: "public.app-category.developer-tools",
    target: dirOnly ? ["dir"] : ["dmg", "zip"],
    hardenedRuntime: true,
    entitlements: path.join(root, "build/entitlements.mac.plist"),
    entitlementsInherit: path.join(root, "build/entitlements.mac.plist"),
    notarize: signed.notarize,
  },
  dmg: { title: "Workbench ${version}" },
  win: {
    target: dirOnly ? ["dir"] : [{ target: "nsis", arch: ["x64", "arm64"] }],
    ...(signed.winAzure
      ? {
          azureSignOptions: {
            endpoint: process.env.WB_AZURE_ENDPOINT,
            codeSigningAccountName: process.env.WB_AZURE_ACCOUNT,
            certificateProfileName: process.env.WB_AZURE_PROFILE,
          },
        }
      : {}),
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    shortcutName: "Workbench",
  },
  linux: {
    target: dirOnly ? ["dir"] : ["AppImage", "deb"],
    category: "Development",
    syncDesktopName: true,
    maintainer,
    synopsis: "Build with AI agents and understand every step.",
  },
  deb: { depends: ["git"] },
};

const builder = require("electron-builder");
const out = await builder.build({ config, publish });
step("done");
for (const f of out) console.log(path.relative(repoRoot, f));
if (!existsSync(path.join(root, "release"))) process.exitCode = 1;
