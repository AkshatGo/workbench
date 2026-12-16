export * from "./types.ts";
export { scan, dedupe, junkCount, type ScanOptions } from "./scan.ts";
export { applyFixes, removeDependency, type FixReport } from "./fix.ts";
export { quarantine, detectChecks, runProjectChecks, type Check, type CheckResult, type QuarantineEvent, type QuarantineResult, type QuarantineOptions } from "./quarantine.ts";
export { IgnoreStore } from "./ignore.ts";
export { commentedBlocks } from "./analyzers/leftovers.ts";
