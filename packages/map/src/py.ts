import type { Node } from "web-tree-sitter";
import { emptyFacts, type FileFacts } from "./facts.ts";
import { parse } from "./parser.ts";
import { sdkFor } from "./sdks.ts";
import { line, stringValue, walk } from "./walk.ts";

const ROUTE_METHODS = new Set(["get", "post", "put", "patch", "delete", "options", "head", "websocket", "route", "api_route"]);

/** Extract map facts from a Python file (FastAPI, Flask, SQLAlchemy, SQLModel). */
export async function pyFacts(file: string, source: string): Promise<FileFacts> {
  const tree = await parse(source, "python");
  const f = emptyFacts(file, "python");

  for (const n of walk(tree.rootNode)) {
    switch (n.type) {
      case "import_statement": {
        for (const c of n.namedChildren) {
          if (!c) continue;
          const mod = c.type === "aliased_import" ? c.childForFieldName("name")?.text : c.type === "dotted_name" ? c.text : undefined;
          const alias = c.type === "aliased_import" ? c.childForFieldName("alias")?.text : undefined;
          if (mod) f.imports.push({ source: mod, names: [alias ?? mod.split(".")[0]!], line: line(n) });
        }
        break;
      }
      case "import_from_statement": {
        const mod = n.childForFieldName("module_name")?.text;
        if (!mod) break;
        const names: string[] = [];
        for (const c of n.childrenForFieldName("name")) {
          if (!c) continue;
          if (c.type === "aliased_import") names.push(c.childForFieldName("alias")?.text ?? c.childForFieldName("name")?.text ?? "");
          else names.push(c.text);
        }
        if (n.namedChildren.some((c) => c?.type === "wildcard_import")) names.push("*");
        f.imports.push({ source: mod, names: names.filter(Boolean), line: line(n) });
        // `from . import users` imports a module named users: record it as a submodule import too.
        if (/^\.+$/.test(mod)) for (const nm of names) f.imports.push({ source: mod + nm, names: ["*"], line: line(n), });
        break;
      }
      case "decorated_definition": {
        const def = n.childForFieldName("definition");
        const handler = def?.childForFieldName("name")?.text;
        for (const d of n.namedChildren) {
          if (d?.type !== "decorator") continue;
          const call = d.namedChild(0);
          if (call?.type !== "call") continue;
          const fn = call.childForFieldName("function");
          if (fn?.type !== "attribute") continue;
          const owner = fn.childForFieldName("object")?.text;
          const method = fn.childForFieldName("attribute")?.text ?? "";
          if (!owner || !ROUTE_METHODS.has(method)) continue;
          const args = call.childForFieldName("arguments");
          const path = stringValue(args?.namedChildren.find((a) => a?.type === "string"));
          if (path === null) continue;
          let methods = [method === "websocket" ? "WS" : method.toUpperCase()];
          if (method === "route" || method === "api_route") {
            const kw = keyword(args, "methods");
            methods = kw ? [...walk(kw)].filter((s) => s.type === "string").map((s) => (stringValue(s) ?? "").toUpperCase()) : ["GET"];
          }
          for (const m of methods) f.routes.push({ method: m, path, line: line(d), owner, handler });
        }
        break;
      }
      case "assignment": {
        const left = n.childForFieldName("left");
        const right = n.childForFieldName("right");
        if (left?.type !== "identifier" || right?.type !== "call") break;
        const fnName = right.childForFieldName("function")?.text ?? "";
        const short = fnName.split(".").pop() ?? "";
        const args = right.childForFieldName("arguments");
        if (short === "FastAPI") f.apps.push({ kind: "fastapi", symbol: left.text });
        if (short === "Flask") f.apps.push({ kind: "flask", symbol: left.text });
        if (short === "APIRouter") f.routerPrefixes[left.text] = stringValue(keyword(args, "prefix")) ?? "";
        if (short === "Blueprint") f.routerPrefixes[left.text] = stringValue(keyword(args, "url_prefix")) ?? "";
        break;
      }
      case "call": {
        const fn = n.childForFieldName("function");
        const args = n.childForFieldName("arguments");
        if (fn?.type === "attribute") {
          const attr = fn.childForFieldName("attribute")?.text;
          const obj = fn.childForFieldName("object")?.text ?? "";
          if (attr === "include_router" || attr === "register_blueprint") {
            const target = args?.namedChildren.find((a) => a && a.type !== "keyword_argument");
            const prefix = stringValue(keyword(args, attr === "include_router" ? "prefix" : "url_prefix")) ?? "";
            if (target) f.mounts.push({ target: target.text, prefix });
          }
          // os.getenv("X"), os.environ.get("X")
          if ((obj === "os" && attr === "getenv") || (obj === "os.environ" && attr === "get")) {
            const key = stringValue(args?.namedChild(0));
            if (key) f.env.push(key);
          }
        }
        break;
      }
      case "subscript": {
        if (n.childForFieldName("value")?.text === "os.environ") {
          const key = stringValue(n.childForFieldName("subscript"));
          if (key) f.env.push(key);
        }
        break;
      }
      case "class_definition": {
        const name = n.childForFieldName("name")?.text;
        if (!name) break;
        const body = n.childForFieldName("body");
        let table: string | null = null;
        for (const stmt of body?.namedChildren ?? []) {
          const a = stmt?.type === "expression_statement" ? stmt.namedChild(0) : null;
          if (a?.type === "assignment" && a.childForFieldName("left")?.text === "__tablename__") {
            table = stringValue(a.childForFieldName("right"));
          }
        }
        // SQLModel: class Hero(SQLModel, table=True)
        const supers = n.childForFieldName("superclasses");
        if (!table && supers && /\btable\s*=\s*True\b/.test(supers.text)) table = name.toLowerCase();
        if (table) f.tables.push({ name: table, symbol: name, line: line(n) });
        break;
      }
    }
  }

  for (const imp of f.imports) {
    if (sdkFor(imp.source, "python")) f.sdkModules.push(imp.source);
  }
  f.env = [...new Set(f.env)];
  return f;
}

function keyword(args: Node | null | undefined, name: string): Node | null {
  for (const a of args?.namedChildren ?? []) {
    if (a?.type === "keyword_argument" && a.childForFieldName("name")?.text === name) return a.childForFieldName("value");
  }
  return null;
}
