import { test } from "node:test"
import assert from "node:assert/strict"
import { sum } from "./sum.mts"
test("sum adds", () => assert.equal(sum(2, 3), 5))
