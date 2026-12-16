import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkpoint, Gate, type Approver } from "@workbench/core";
import { collectFacts } from "@workbench/map";
import { projectContext } from "./project.ts";
import { themeById, themeCss, themePath } from "./themes.ts";

/** Write a starter theme into the project, through the same card and checkpoint as any agent edit. */
export async function applyTheme(root: string, id: string, approver: Approver): Promise<{ ok: boolean; path?: string; message: string }> {
  const theme = themeById(id);
  if (!theme) return { ok: false, message: `No theme "${id}". Try drafting, ledger or signal.` };
  const ctx = await projectContext(root);
  const files = (await collectFacts(root)).files;
  const rel = themePath(ctx.framework, files);
  const content = themeCss(theme);
  const gate = new Gate({ root, approver });
  const r = await gate.check({ tool: "Write", input: { file_path: path.join(root, rel), content } });
  if (!r.allowed) return { ok: false, message: r.message ?? "Not applied." };
  const text = typeof r.updatedInput?.content === "string" ? r.updatedInput.content : content;
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
  await checkpoint(root, { stepId: `theme-${theme.id}`, title: `Theme: ${theme.name}`, files: [rel] });
  const hint = ctx.framework === "nextjs" ? ` Import it once in your root layout: import "./theme.css";` : ` Link it from your base template.`;
  return { ok: true, path: rel, message: `Wrote ${rel}.${hint}` };
}
