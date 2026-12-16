import { LANES, type BuildMap } from "./types.ts";

/** A plain-text rendering of the map for terminals and logs. */
export function renderText(map: BuildMap): string {
  const out: string[] = [];
  const langs = map.languages.map((l) => (l === "javascript" ? "JS" : "PY")).join("+") || "?";
  out.push(`Build Map  ${langs}  ${map.frameworks.join(", ") || "no framework"}  [${map.coverage}]`);
  out.push(`${map.stats.parsed} files parsed in ${map.stats.ms} ms`);
  for (const lane of LANES) {
    const boxes = map.boxes.filter((b) => b.lane === lane.id);
    if (!boxes.length) continue;
    out.push("", `${lane.title.toUpperCase()}`);
    for (const b of boxes) {
      const where = b.file ? `  ${b.file}${b.line ? `:${b.line}` : ""}` : "";
      out.push(`  ▢ ${b.label.padEnd(28)} ${b.detail}${where}`);
      for (const e of map.edges.filter((e) => e.from === b.id)) {
        const to = map.boxes.find((x) => x.id === e.to);
        out.push(`      → ${to?.label ?? e.to}  (${e.via})`);
      }
    }
  }
  if (map.notes.length) out.push("", "NOTES", ...map.notes.map((n) => `  · ${n}`));
  return out.join("\n");
}
