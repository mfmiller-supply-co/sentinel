import test from "node:test";
import assert from "node:assert/strict";
import { l2Normalize } from "./index.js";

test("l2Normalize produces unit-length vector", () => {
  const v = l2Normalize([3, 4, 0]);
  assert.equal(v.length, 3);
  assert.ok(Math.abs(v[0] - 0.6) < 1e-5);
  assert.ok(Math.abs(v[1] - 0.8) < 1e-5);
});
