// Builds the sample data the UI preview uses (browser mode, tests, screenshots).
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildMap } from "@workbench/map";

const root = path.resolve(import.meta.dirname, "../../../fixtures/next-rag");
const map = await buildMap(root);
const files: Record<string, string> = {};
for (const b of map.boxes) if (b.file && !files[b.file]) files[b.file] = readFileSync(path.join(root, b.file), "utf8");
for (const f of ["src/lib/rag.ts", "src/db/index.ts"]) files[f] = readFileSync(path.join(root, f), "utf8");
writeFileSync(path.resolve(import.meta.dirname, "../src/renderer/mock-data.json"), JSON.stringify({ map: { ...map, root: "/home/dev/next-rag" }, files }, null, 2));
console.log(`mock data: ${map.boxes.length} boxes, ${map.edges.length} edges`);
