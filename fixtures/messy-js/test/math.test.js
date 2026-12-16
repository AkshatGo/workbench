import { test } from "node:test";
import assert from "node:assert/strict";
import { run } from "../src/index.js";

test("run adds values into a report", () => {
  assert.match(run([1, 2, 3]), /Total: 6/);
});
