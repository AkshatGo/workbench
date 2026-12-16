import { realpathSync, existsSync } from "node:fs";
import path from "node:path";

/**
 * Resolve `p` against the project root and confirm it stays inside it,
 * following symlinks on the part of the path that exists.
 * Returns null when the path escapes the root.
 */
export function resolveInside(root: string, p: string): { abs: string; rel: string } | null {
  // .native expands Windows 8.3 short names (PROGRA~1, ENVLOC~1.LOC) to their real names.
  const realRoot = realpathSync.native(path.resolve(root));
  const abs = path.resolve(realRoot, p);
  const real = realpathDeepestExisting(abs);
  const rel = path.relative(realRoot, real);
  if (rel === "") return { abs: real, rel: "." };
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) return null;
  return { abs: real, rel: rel.split(path.sep).join("/") };
}

/** realpath of the longest existing prefix, with the missing tail appended. */
function realpathDeepestExisting(abs: string): string {
  let head = abs;
  const tail: string[] = [];
  while (!existsSync(head)) {
    const parent = path.dirname(head);
    if (parent === head) break;
    tail.unshift(path.basename(head));
    head = parent;
  }
  const realHead = existsSync(head) ? realpathSync.native(head) : head;
  return path.join(realHead, ...tail);
}
