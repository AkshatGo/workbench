/**
 * Three starter themes, each a point of view rather than a default. Every
 * pair a theme uses for text passes WCAG AA (4.5:1) in light and dark; the
 * tests check it. No Node code here: the desktop renderer imports this file.
 */
import { contrast } from "./color.ts";

export interface Palette {
  bg: string;
  surface: string;
  text: string;
  muted: string;
  rule: string;
  accent: string;
  /** Text on an accent-filled button. */
  accentText: string;
}

export interface Theme {
  id: "drafting" | "ledger" | "signal";
  name: string;
  /** One line on the feeling, for the picker. */
  idea: string;
  fonts: { head: string; body: string; mono: string };
  radius: string;
  light: Palette;
  dark: Palette;
}

export const THEMES: Theme[] = [
  {
    id: "drafting",
    name: "Drafting",
    idea: "A technical drawing: paper and ink, thin rules, mono labels, one vermilion accent.",
    fonts: { head: "Space Grotesk", body: "IBM Plex Sans", mono: "JetBrains Mono" },
    radius: "2px",
    light: { bg: "#f3f0e8", surface: "#fbf9f4", text: "#22201c", muted: "#5f5a50", rule: "#d9d3c5", accent: "#b5381a", accentText: "#ffffff" },
    dark: { bg: "#0f141e", surface: "#141b27", text: "#e9e6dd", muted: "#a3abb8", rule: "#263042", accent: "#ff7046", accentText: "#1a0d08" },
  },
  {
    id: "ledger",
    name: "Ledger",
    idea: "Editorial and warm: a serif for headlines, generous margins, a deep green that reads as trust.",
    fonts: { head: "Fraunces", body: "Source Sans 3", mono: "IBM Plex Mono" },
    radius: "6px",
    light: { bg: "#fbf7f0", surface: "#ffffff", text: "#1f1a14", muted: "#5e5548", rule: "#e6dccb", accent: "#1d5c4a", accentText: "#ffffff" },
    dark: { bg: "#16130f", surface: "#1e1a15", text: "#efe7da", muted: "#b5aa98", rule: "#3a332a", accent: "#6fc2a3", accentText: "#0d1f19" },
  },
  {
    id: "signal",
    name: "Signal",
    idea: "Loud and direct: near-black and off-white, a heavy grotesk, one highlighter yellow.",
    fonts: { head: "Archivo", body: "Public Sans", mono: "Space Mono" },
    radius: "0px",
    light: { bg: "#f4f4f0", surface: "#ffffff", text: "#0b0b0c", muted: "#4a4a4f", rule: "#0b0b0c", accent: "#0b0b0c", accentText: "#f5d90a" },
    dark: { bg: "#0b0b0c", surface: "#151517", text: "#f4f4f0", muted: "#b4b4ad", rule: "#38383c", accent: "#f5d90a", accentText: "#0b0b0c" },
  },
];

export const themeById = (id: string) => THEMES.find((t) => t.id === id);

/** The text pairs a theme must keep readable. */
export function themePairs(p: Palette): { name: string; ratio: number }[] {
  return [
    { name: "text on bg", ratio: contrast(p.text, p.bg) },
    { name: "text on surface", ratio: contrast(p.text, p.surface) },
    { name: "muted on bg", ratio: contrast(p.muted, p.bg) },
    { name: "button text on accent", ratio: contrast(p.accentText, p.accent) },
  ];
}

/** The theme as one CSS file: tokens for light and dark, fonts, and a Tailwind v4 mapping. */
export function themeCss(t: Theme): string {
  const vars = (p: Palette) =>
    Object.entries(p)
      .map(([k, v]) => `  --${k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}: ${v};`)
      .join("\n");
  const family = (f: string) => f.replace(/ /g, "+");
  return `/* ${t.name} theme by Workbench. ${t.idea}
   Every text colour pair here passes WCAG AA (4.5:1). Change tokens, not components. */
@import url("https://fonts.googleapis.com/css2?family=${family(t.fonts.head)}:wght@500;700&family=${family(t.fonts.body)}:wght@400;600&family=${family(t.fonts.mono)}&display=swap");

:root {
${vars(t.light)}
  --font-head: "${t.fonts.head}", ui-sans-serif, system-ui, sans-serif;
  --font-body: "${t.fonts.body}", ui-sans-serif, system-ui, sans-serif;
  --font-mono: "${t.fonts.mono}", ui-monospace, monospace;
  --radius: ${t.radius};
  color-scheme: light;
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${vars(t.dark).replace(/^/gm, "  ")}
    color-scheme: dark;
  }
}
[data-theme="dark"] {
${vars(t.dark)}
  color-scheme: dark;
}

body {
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-body);
}
h1, h2, h3 {
  font-family: var(--font-head);
}
code, pre, kbd {
  font-family: var(--font-mono);
}
:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* Tailwind v4: bg-bg, text-muted, border-rule, bg-accent, text-accent-text, font-head … */
@theme inline {
  --color-bg: var(--bg);
  --color-surface: var(--surface);
  --color-text: var(--text);
  --color-muted: var(--muted);
  --color-rule: var(--rule);
  --color-accent: var(--accent);
  --color-accent-text: var(--accent-text);
  --font-head: var(--font-head);
  --font-body: var(--font-body);
  --font-mono: var(--font-mono);
}
`;
}

/** Where the theme file goes for each kind of project. */
export function themePath(framework: string | null, files: string[]): string {
  if (framework === "nextjs") return files.some((f) => f.startsWith("src/app/")) ? "src/app/theme.css" : files.some((f) => f.startsWith("app/")) ? "app/theme.css" : "styles/theme.css";
  if (framework === "fastapi" || framework === "flask") return files.some((f) => f.startsWith("app/static/")) ? "app/static/theme.css" : "static/theme.css";
  return files.some((f) => f.startsWith("src/")) ? "src/theme.css" : "theme.css";
}
