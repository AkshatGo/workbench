import type { Node } from "web-tree-sitter";
import { emptyFacts, type FileFacts } from "./facts.ts";
import { parse, type Grammar } from "./parser.ts";
import { sdkFor } from "./sdks.ts";
import { line, stringValue, walk } from "./walk.ts";

const HTTP = new Set(["get", "post", "put", "patch", "delete", "options", "head", "all"]);
const NEXT_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]);
const TABLE_FNS = new Set(["pgTable", "sqliteTable", "mysqlTable", "pgTableCreator"]);

/** Extract map facts from a JavaScript or TypeScript file. */
export async function jsFacts(file: string, source: string, grammar: Grammar): Promise<FileFacts> {
  const tree = await parse(source, grammar);
  const f = emptyFacts(file, "javascript");
  const expressVars = new Set<string>();

  for (const n of walk(tree.rootNode)) {
    switch (n.type) {
      case "import_statement": {
        const src = stringValue(n.childForFieldName("source"));
        if (src === null) break;
        const names: string[] = [];
        for (const c of walk(n)) {
          if (c.type === "import_clause") {
            for (const k of c.namedChildren) {
              if (!k) continue;
              if (k.type === "identifier") names.push(k.text);
              if (k.type === "namespace_import") names.push("*");
            }
          }
          if (c.type === "import_specifier") {
            const alias = c.childForFieldName("alias") ?? c.childForFieldName("name");
            if (alias) names.push(alias.text);
          }
        }
        f.imports.push({ source: src, names: names.length ? names : ["*"], line: line(n) });
        break;
      }
      case "export_statement": {
        const decl = n.childForFieldName("declaration");
        if (decl) {
          const name = decl.childForFieldName("name");
          if (name) f.exports.push(name.text);
          for (const d of decl.namedChildren) {
            if (d?.type === "variable_declarator") {
              const nm = d.childForFieldName("name");
              if (nm?.type === "identifier") f.exports.push(nm.text);
            }
          }
        }
        for (const c of n.namedChildren) {
          if (c?.type === "export_clause") {
            for (const s of c.namedChildren) {
              const nm = s?.childForFieldName("alias") ?? s?.childForFieldName("name");
              if (nm) f.exports.push(nm.text);
            }
          }
        }
        if (/^export\s+default\b/.test(n.text)) f.exports.push("default");
        // `export const POST = handler` / `export { handler as GET }` are both covered above.
        const src = stringValue(n.childForFieldName("source"));
        if (src) f.imports.push({ source: src, names: ["*"], line: line(n) });
        break;
      }
      case "variable_declarator": {
        const name = n.childForFieldName("name");
        const value = n.childForFieldName("value");
        if (!name || !value) break;
        const call = value.type === "await_expression" ? value.namedChild(0) : value;
        if (call?.type !== "call_expression") break;
        const fn = call.childForFieldName("function");
        const fnText = fn?.text ?? "";
        if (fnText === "express" || fnText === "express.Router" || fnText === "Router") {
          if (name.type === "identifier") {
            expressVars.add(name.text);
            if (fnText === "express") f.apps.push({ kind: "express", symbol: name.text });
          }
        }
        if (TABLE_FNS.has(fnText)) {
          const tableName = stringValue(call.childForFieldName("arguments")?.namedChild(0));
          if (tableName && name.type === "identifier") f.tables.push({ name: tableName, symbol: name.text, line: line(n) });
        }
        if (fnText === "require" && name.type === "identifier") {
          const src = stringValue(call.childForFieldName("arguments")?.namedChild(0));
          if (src) f.imports.push({ source: src, names: [name.text], line: line(n) });
        }
        if (fnText === "require" && name.type === "object_pattern") {
          const src = stringValue(call.childForFieldName("arguments")?.namedChild(0));
          if (src) {
            const names = [...walk(name)].filter((k) => k.type === "shorthand_property_identifier_pattern" || (k.type === "identifier" && k.parent?.type !== "pair_pattern")).map((k) => k.text);
            f.imports.push({ source: src, names: names.length ? names : ["*"], line: line(n) });
          }
        }
        break;
      }
      case "call_expression": {
        const fn = n.childForFieldName("function");
        const args = n.childForFieldName("arguments");
        if (!fn) break;
        // require("x") / import("x")
        if ((fn.type === "identifier" && fn.text === "require") || fn.type === "import") {
          const src = stringValue(args?.namedChild(0));
          if (src && n.parent?.type !== "variable_declarator") {
            f.imports.push({ source: src, names: ["*"], line: line(n) });
          }
          break;
        }
        // fetch("/api/x"), axios.post("/api/x")
        if ((fn.type === "identifier" && (fn.text === "fetch" || fn.text === "ky" || fn.text === "useSWR")) || (fn.type === "member_expression" && /^(axios|ky|api|client|http)$/.test(fn.childForFieldName("object")?.text ?? ""))) {
          const url = stringValue(args?.namedChild(0));
          if (url && url.startsWith("/")) f.fetches.push({ url: url.split("?")[0]!, line: line(n) });
          break;
        }
        // app.get("/x", ...), router.post("/x", ...), app.use("/x", router)
        if (fn.type === "member_expression") {
          const obj = fn.childForFieldName("object")?.text ?? "";
          const prop = fn.childForFieldName("property")?.text ?? "";
          // mongoose.model("User", schema), sequelize.define("User", {...})
          if ((prop === "model" && /^(mongoose|connection|conn|db)$/.test(obj)) || (prop === "define" && /^(sequelize|db)$/.test(obj))) {
            const nm = stringValue(args?.namedChild(0));
            const decl = n.parent?.type === "variable_declarator" ? n.parent.childForFieldName("name")?.text : undefined;
            if (nm && (args?.namedChildCount ?? 0) >= 2) f.tables.push({ name: nm, symbol: decl ?? nm, line: line(n), orm: prop === "model" ? "Mongoose" : "Sequelize" });
            break;
          }
          if (!expressVars.has(obj)) break;
          const first = args?.namedChild(0);
          const path = stringValue(first);
          if (HTTP.has(prop) && path !== null) {
            const handler = args?.namedChild(args.namedChildCount - 1);
            const view = handler && /function|arrow_function/.test(handler.type) ? renderedView(handler) : undefined;
            f.routes.push({ method: prop === "all" ? "ANY" : prop.toUpperCase(), path, line: line(n), owner: obj, handler: handler?.type === "identifier" ? handler.text : undefined, ...(view ? { view } : {}) });
          } else if (prop === "use" && path !== null) {
            const st = staticDir(args?.namedChild(1));
            if (st) f.statics.push({ dir: st, line: line(n) });
            for (let i = 1; i < (args?.namedChildCount ?? 0); i++) {
              const a = args!.namedChild(i);
              if (a?.type === "identifier") f.mounts.push({ target: a.text, prefix: path });
            }
          } else if (prop === "use" && path === null) {
            const st = staticDir(first);
            if (st) f.statics.push({ dir: st, line: line(n) });
          } else if (prop === "route" && path !== null) {
            // app.route("/x").get(...).post(...)
            let p: Node | null = n.parent;
            while (p && (p.type === "member_expression" || p.type === "call_expression")) {
              if (p.type === "member_expression") {
                const m = p.childForFieldName("property")?.text ?? "";
                if (HTTP.has(m)) f.routes.push({ method: m.toUpperCase(), path, line: line(n), owner: obj });
              }
              p = p.parent;
            }
          }
        }
        break;
      }
      case "member_expression": {
        // process.env.X and import.meta.env.X
        const obj = n.childForFieldName("object")?.text;
        if (obj === "process.env" || obj === "import.meta.env") {
          const prop = n.childForFieldName("property")?.text;
          if (prop) f.env.push(prop);
        }
        break;
      }
      case "subscript_expression": {
        if (n.childForFieldName("object")?.text === "process.env") {
          const key = stringValue(n.childForFieldName("index"));
          if (key) f.env.push(key);
        }
        break;
      }
    }
  }

  for (const imp of f.imports) {
    if (sdkFor(imp.source, "javascript")) f.sdkModules.push(imp.source);
  }
  f.env = [...new Set(f.env)];
  f.exports = [...new Set(f.exports)];
  return f;
}

/** res.render("view") inside an inline route handler. */
function renderedView(handler: Node): string | undefined {
  for (const c of walk(handler)) {
    if (c.type !== "call_expression") continue;
    const fn = c.childForFieldName("function");
    if (fn?.type === "member_expression" && fn.childForFieldName("property")?.text === "render") {
      const v = stringValue(c.childForFieldName("arguments")?.namedChild(0));
      if (v) return v;
    }
  }
  return undefined;
}

/** express.static("public") / express.static(path.join(__dirname, "public")). */
function staticDir(n: Node | null | undefined): string | undefined {
  if (n?.type !== "call_expression" || !/\.static$|^static$/.test(n.childForFieldName("function")?.text ?? "")) return undefined;
  const a = n.childForFieldName("arguments")?.namedChild(0);
  const direct = stringValue(a);
  if (direct !== null) return direct.replace(/^\.\//, "");
  const strs = a ? [...walk(a)].filter((x) => x.type === "string").map((x) => stringValue(x) ?? "") : [];
  return strs.length ? strs[strs.length - 1]!.replace(/^\.\//, "") : undefined;
}

export function nextMethods(f: FileFacts): string[] {
  return f.exports.filter((e) => NEXT_METHODS.has(e));
}
