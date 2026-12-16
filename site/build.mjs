// Builds the landing page into site/dist: the static page, screenshots, the demo video,
// and the real desktop UI running on its built-in sample backend at /demo.
import { cpSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const out = path.join(here, "dist");
rmSync(out, { recursive: true, force: true });
mkdirSync(path.join(out, "fonts"), { recursive: true });

for (const f of ["index.html", "site.css", "site.js"]) cpSync(path.join(here, f), path.join(out, f));
cpSync(path.join(repo, "docs/screenshots"), path.join(out, "screenshots"), { recursive: true });
cpSync(path.join(repo, "docs/media"), path.join(out, "media"), { recursive: true, filter: (s) => !s.endsWith(".gif") });
cpSync(path.join(repo, "apps/desktop/build/icon.png"), path.join(out, "media/icon.png"));
const font = (pkg, file, name) => cpSync(path.join(repo, "node_modules/@fontsource", pkg, "files", file), path.join(out, "fonts", name));
font("space-grotesk", "space-grotesk-latin-500-normal.woff2", "space-grotesk-500.woff2");
font("ibm-plex-sans", "ibm-plex-sans-latin-400-normal.woff2", "plex-400.woff2");
font("ibm-plex-sans", "ibm-plex-sans-latin-500-normal.woff2", "plex-500.woff2");
font("jetbrains-mono", "jetbrains-mono-latin-400-normal.woff2", "mono-400.woff2");

// Outside Electron there is no preload bridge, so the UI uses its sample backend.
await build({
  configFile: path.join(repo, "apps/desktop/vite.config.ts"),
  root: path.join(repo, "apps/desktop/src/renderer"),
  build: { outDir: path.join(out, "demo"), emptyOutDir: true, sourcemap: false },
  logLevel: "warn",
});
console.log("built site/dist");
