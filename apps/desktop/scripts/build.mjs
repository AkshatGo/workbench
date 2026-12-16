// Builds the desktop app: renderer with Vite, main and preload with esbuild.
import { build as esbuild } from "esbuild";
import { build as vite } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);

await vite({ configFile: path.join(root, "vite.config.ts"), logLevel: "warn" });

const common = { bundle: true, platform: "node", target: "node22", sourcemap: true, logLevel: "warning" };
await esbuild({
  ...common,
  entryPoints: ["src/main/main.ts"],
  outfile: "dist/main.mjs",
  format: "esm",
  // Native-ish packages stay as runtime dependencies (wasm files, the agent SDK's bundled CLI).
  external: ["electron", "electron-updater", "web-tree-sitter", "tree-sitter-*", "@anthropic-ai/claude-agent-sdk", "knip", "jscpd"],
  // Release builds set WB_CRASH_URL; without it, opted-in crash reports stay on the developer's computer.
  define: { __CRASH_URL__: JSON.stringify(process.env.WB_CRASH_URL ?? "") },
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
await esbuild({ ...common, entryPoints: ["src/preload/preload.ts"], outfile: "dist/preload.cjs", format: "cjs", external: ["electron"] });
console.log("built apps/desktop/dist");
