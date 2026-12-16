import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { contrast } from "./color.ts";

/**
 * Design lint: the marks of a generic, rushed UI, and the accessibility
 * mistakes that come with them. Plain rules with a reason each, so the
 * developer learns the "why", not just the fix.
 */

export interface DesignFinding {
  rule: string;
  severity: "error" | "warn";
  file: string;
  line: number;
  message: string;
  fix: string;
}

const EXT = /\.(css|scss|tsx|jsx|html|vue|svelte|astro)$/;
const SKIP = new Set(["node_modules", ".git", ".next", "dist", "build", "out", ".venv", "venv", "coverage", ".turbo", "fixtures"]);

const PURPLE_HEX = /#(6366f1|4f46e5|4338ca|818cf8|8b5cf6|7c3aed|6d28d9|a855f7|9333ea|c084fc|a78bfa)\b/i;
const EMOJI = /\p{Extended_Pictographic}/u;

/** Tailwind greys that fail 4.5:1 as text on white. */
const LOW_CONTRAST_TW = /\btext-(gray|slate|zinc|neutral|stone)-(200|300|400)\b/;

export function designLint(root: string, maxFiles = 3000): DesignFinding[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name) || files.length >= maxFiles) continue;
      const abs = path.join(dir, name);
      const st = statSync(abs);
      if (st.isDirectory()) walk(abs);
      else if (EXT.test(name) && st.size < 512 * 1024) files.push(path.relative(root, abs).split(path.sep).join("/"));
    }
  };
  walk(root);

  const out: DesignFinding[] = [];
  const colors = new Map<string, { file: string; line: number }>();
  const fontsUsed = new Set<string>();
  let fontDecl: { file: string; line: number } | null = null;
  let indigo = 0;
  let indigoAt: { file: string; line: number } | null = null;

  for (const file of files) {
    const text = readFileSync(path.join(root, file), "utf8");
    const lines = text.split("\n");
    const hasFocusVisible = /focus-visible|:focus\b|focus:ring|focus:outline|focus-visible:/.test(text);
    const isMarkup = /\.(tsx|jsx|html|vue|svelte|astro)$/.test(file);
    lines.forEach((l, i) => {
      const at = { file, line: i + 1 };
      if (/bg-gradient-to-\w+[^"'`]*from-(indigo|purple|violet|fuchsia)-\d+/.test(l) || (/linear-gradient\(/.test(l) && PURPLE_HEX.test(l)))
        out.push({ ...at, rule: "ai-gradient", severity: "warn", message: "Indigo-to-purple gradient: the default look of generated apps.", fix: "Use one brand colour, flat, and save gradients for something that means something. A Workbench theme gives you a palette." });
      const uses = [...l.matchAll(/\b(bg|text|border|ring|from|to)-indigo-[4-7]00\b|#(6366f1|4f46e5)\b/gi)].length;
      if (uses) {
        indigo += uses;
        indigoAt ??= at;
      }
      for (const m of l.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) if (/\.(s?css)$/.test(file) || /style=|className=.*\[#/.test(l)) colors.set(m[0].toLowerCase(), colors.get(m[0].toLowerCase()) ?? at);
      const ff = /font-family\s*:\s*([^;]+)/i.exec(l) ?? /next\/font\/google['"]?\s*;?\s*$/.exec(l) ?? null;
      if (ff) {
        fontDecl ??= at;
        const first = (ff[1] ?? "").split(",")[0]!.replace(/["']/g, "").trim();
        if (first && !/^var\(/.test(first)) fontsUsed.add(first.toLowerCase());
      }
      const gfont = /import\s*\{\s*([\w\s,]+)\}\s*from\s*["']next\/font\/google["']/.exec(l);
      if (gfont) for (const f of gfont[1]!.split(",")) fontsUsed.add(f.trim().replace(/_/g, " ").toLowerCase());
      if (/lorem ipsum|\bYour Company\b|via\.placeholder\.com|placehold\.co|placekitten/i.test(l))
        out.push({ ...at, rule: "placeholder", severity: "error", message: "Placeholder text or image left in the UI.", fix: "Write the real words; they are part of the design." });
      if (isMarkup && /<h[1-3][^>]*>[^<]*/.test(l) && EMOJI.test(l.replace(/<[^>]*>/g, "")))
        out.push({ ...at, rule: "emoji-heading", severity: "warn", message: "Emoji in a heading: reads as generated, and screen readers announce it.", fix: "Let the words carry the heading; use an icon with aria-hidden if you need one." });
      if (/outline\s*:\s*(none|0)\b|\boutline-none\b/.test(l) && !hasFocusVisible)
        out.push({ ...at, rule: "focus-hidden", severity: "error", message: "Focus outline removed with no replacement: keyboard users cannot see where they are.", fix: "Keep the outline, or add a visible :focus-visible style." });
      if (isMarkup && /<img\b/.test(l) && !/\balt\s*=/.test(l) && !/\{\.\.\./.test(l))
        out.push({ ...at, rule: "img-alt", severity: "error", message: "Image without alt text.", fix: 'Describe the image in alt, or use alt="" if it is decoration.' });
      if (isMarkup && LOW_CONTRAST_TW.test(l) && !/dark:|bg-(gray|slate|zinc|neutral|stone)-(7|8|9)00|bg-black/.test(l))
        out.push({ ...at, rule: "contrast", severity: "warn", message: `${LOW_CONTRAST_TW.exec(l)![0]} is below 4.5:1 on a white background.`, fix: "Use the 500 or darker shade for text, or check the pair in a contrast checker." });
    });
    // CSS rules with both a text and a background colour: check the pair.
    if (/\.(s?css)$/.test(file)) {
      for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const body = m[2]!;
        const fg = /(?:^|[;\s])color\s*:\s*(#[0-9a-f]{3,6})\b/i.exec(body)?.[1];
        const bg = /background(?:-color)?\s*:\s*(#[0-9a-f]{3,6})\b/i.exec(body)?.[1];
        if (fg && bg) {
          const ratio = contrast(fg, bg);
          if (ratio < 4.5) out.push({ file, line: text.slice(0, m.index).split("\n").length, rule: "contrast", severity: "error", message: `${fg} on ${bg} is ${ratio.toFixed(1)}:1; body text needs 4.5:1.`, fix: "Darken the text or lighten the background until the pair passes." });
        }
      }
    }
  }
  if (indigo >= 3 && indigoAt) out.push({ ...(indigoAt as { file: string; line: number }), rule: "default-palette", severity: "warn", message: `Tailwind's indigo is the main colour (${indigo} uses): the framework default, not a choice.`, fix: "Pick a theme (wb theme list) or set your own brand colour as a token." });
  if (fontDecl && fontsUsed.size > 0 && [...fontsUsed].every((f) => /^(inter|arial|helvetica|system-ui|-apple-system|sans-serif|roboto)$/.test(f)))
    out.push({ ...(fontDecl as { file: string; line: number }), rule: "default-font", severity: "warn", message: "Only a default sans font (Inter, Arial or the system font).", fix: "Pair a display face for headings with a readable body face; every Workbench theme does." });
  if (colors.size > 14) {
    const first = [...colors.values()][0]!;
    out.push({ ...first, rule: "too-many-colors", severity: "warn", message: `${colors.size} different hex colours in stylesheets.`, fix: "Move colours into a handful of tokens (CSS variables) and use only those." });
  }
  return out.sort((a, b) => (a.severity === b.severity ? a.file.localeCompare(b.file) || a.line - b.line : a.severity === "error" ? -1 : 1));
}

export { contrast } from "./color.ts";
