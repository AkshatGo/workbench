import type { Node } from "web-tree-sitter";

export function* walk(node: Node): Generator<Node> {
  const stack: Node[] = [node];
  while (stack.length) {
    const n = stack.pop()!;
    yield n;
    for (let i = n.namedChildCount - 1; i >= 0; i--) {
      const c = n.namedChild(i);
      if (c) stack.push(c);
    }
  }
}

/** The text of a string literal node, without quotes. Template strings get ${…} replaced by ":param". */
export function stringValue(node: Node | null | undefined): string | null {
  if (!node) return null;
  if (node.type === "string") {
    const frag = node.namedChildren.filter((c) => c && (c.type === "string_fragment" || c.type === "string_content")).map((c) => c!.text);
    if (frag.length || node.text.length <= 2) return frag.join("");
    return node.text.replace(/^[rRbBuUfF]*("""|'''|"|')/, "").replace(/("""|'''|"|')$/, "");
  }
  if (node.type === "template_string") {
    return node.text.slice(1, -1).replace(/\$\{[^}]*\}/g, ":param");
  }
  return null;
}

export const line = (n: Node) => n.startPosition.row + 1;
