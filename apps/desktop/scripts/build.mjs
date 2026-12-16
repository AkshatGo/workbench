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
  // WB_SERVER_URL and WB_LICENCE_PUBLIC_KEY turn on accounts, Pro and server crash intake; without them the app is fully local.
  define: {
    __CRASH_URL__: JSON.stringify(process.env.WB_CRASH_URL ?? (process.env.WB_SERVER_URL ? `${process.env.WB_SERVER_URL.replace(/\/$/, "")}/crash` : "")),
    __SERVER_URL__: JSON.stringify((process.env.WB_SERVER_URL ?? "").replace(/\/$/, "")),
    __SUPPORT_URL__: JSON.stringify(process.env.WB_SUPPORT_URL || "https://github.com/AkshatGo/workbench/issues/new/choose"),
    __LICENCE_PUBLIC_KEY__: JSON.stringify((process.env.WB_LICENCE_PUBLIC_KEY ?? "").replace(/\\n/g, "\n")),
  },
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
await esbuild({ ...common, entryPoints: ["src/preload/preload.ts"], outfile: "dist/preload.cjs", format: "cjs", external: ["electron"] });
console.log("built apps/desktop/dist");
