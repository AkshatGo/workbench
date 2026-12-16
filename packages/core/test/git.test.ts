import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { changes, checkpoint, listCheckpoints, rollback } from "../src/git.ts";
import { tempRepo } from "./helpers.ts";

describe("git checkpoints", () => {
  it("commits a step, lists it, and rolls it back with a revert", async () => {
    const dir = tempRepo({ "a.txt": "one\n" });
    writeFileSync(path.join(dir, "a.txt"), "two\n");
    writeFileSync(path.join(dir, "b.txt"), "new\n");
    expect((await changes(dir)).map((c) => `${c.kind}:${c.path}`).sort()).toEqual(["added:b.txt", "modified:a.txt"]);

    const sha = await checkpoint(dir, { stepId: "s1", title: "Step one" });
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(await changes(dir)).toEqual([]);

    const cps = await listCheckpoints(dir);
    expect(cps).toHaveLength(1);
    expect(cps[0]).toMatchObject({ stepId: "s1", title: "Step one", sha });

    await rollback(dir, sha!);
    expect(readFileSync(path.join(dir, "a.txt"), "utf8")).toBe("one\n");
  });

  it("returns null when there is nothing to commit", async () => {
    const dir = tempRepo({ "a.txt": "x" });
    expect(await checkpoint(dir, { stepId: "s", title: "t" })).toBeNull();
  });

  it("refuses a rollback target that is not a commit id", async () => {
    const dir = tempRepo();
    await expect(rollback(dir, "HEAD; rm -rf /")).rejects.toThrow();
  });
});
