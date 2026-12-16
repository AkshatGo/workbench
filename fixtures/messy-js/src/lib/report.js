export function formatReport(base, total) {
  const lines = [];
  lines.push("Report");
  lines.push("======");
  lines.push(`Source: ${base}`);
  lines.push(`Total: ${total}`);
  const width = Math.max(...lines.map((l) => l.length));
  const border = "-".repeat(width);
  const body = lines.map((l) => `| ${l.padEnd(width)} |`).join("\n");
  return [border, body, border].join("\n");
}

// function oldFormat(total) {
//   const out = [];
//   out.push("Total: " + total);
//   return out.join("\n");
// }
