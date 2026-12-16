import { createRequire } from "node:module";
import { Language, Parser, type Tree } from "web-tree-sitter";

/** Lazy tree-sitter setup; grammars load once per process. */

export type Grammar = "typescript" | "tsx" | "javascript" | "python";

const require = createRequire(import.meta.url);
const WASM: Record<Grammar, string> = {
  typescript: "tree-sitter-typescript/tree-sitter-typescript.wasm",
  tsx: "tree-sitter-typescript/tree-sitter-tsx.wasm",
  javascript: "tree-sitter-javascript/tree-sitter-javascript.wasm",
  python: "tree-sitter-python/tree-sitter-python.wasm",
};

let ready: Promise<void> | null = null;
const languages = new Map<Grammar, Language>();
const parsers = new Map<Grammar, Parser>();

async function init(): Promise<void> {
  await Parser.init();
  for (const g of Object.keys(WASM) as Grammar[]) {
    const lang = await Language.load(require.resolve(WASM[g]));
    languages.set(g, lang);
    const p = new Parser();
    p.setLanguage(lang);
    parsers.set(g, p);
  }
}

export async function parse(source: string, grammar: Grammar): Promise<Tree> {
  ready ??= init();
  await ready;
  const tree = parsers.get(grammar)!.parse(source);
  if (!tree) throw new Error(`could not parse ${grammar}`);
  return tree;
}

export function grammarFor(file: string): Grammar | null {
  if (/\.(ts|mts|cts)$/.test(file)) return "typescript";
  if (/\.tsx$/.test(file)) return "tsx";
  if (/\.(js|jsx|mjs|cjs)$/.test(file)) return "javascript"; // includes JSX
  if (/\.pyi?$/.test(file)) return "python";
  return null;
}
