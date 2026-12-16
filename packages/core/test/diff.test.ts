import { describe, expect, it } from "vitest";
import { lineDiff } from "../src/diff.ts";

describe("lineDiff", () => {
  it("shows added and removed lines with context", () => {
    const d = lineDiff("a\nb\nc\n", "a\nB\nc\nd\n", "f.ts");
    expect(d).toContain("--- a/f.ts");
    expect(d).toContain("-b");
    expect(d).toContain("+B");
    expect(d).toContain("+d");
    expect(d).toContain(" a");
  });
  it("handles a new file", () => {
    expect(lineDiff("", "x\ny\n")).toContain("@@ -1,0 +1,2 @@");
  });
  it("returns only headers when nothing changed", () => {
    expect(lineDiff("same\n", "same\n").split("\n")).toHaveLength(2);
  });
});
