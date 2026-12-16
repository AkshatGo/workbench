import { add } from "./lib/math.js";
import { formatReport } from "./lib/report.js";

const base = process.env.API_URL ?? "http://localhost:3000";

export function run(values) {
  const total = values.reduce((a, b) => add(a, b), 0);
  return formatReport(base, total);
}

export function parseDate(input) {
  // TODO: implement
  throw new Error("Not implemented");
}
