import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { largeDiff } from "./diff-size.mts"

// `git diff --numstat`: added, deleted, path. A binary file has dashes.
const NUMSTAT = [
  "400\t120\tsrc/orders.ts",
  "150\t0\tsrc/orders.test.ts",
  "-\t-\tdocs/diagram.png",
].join("\n")

describe("a large diff", () => {
  it("isn't flagged at or under the limit", () => {
    assert.equal(largeDiff(NUMSTAT, 670), undefined)
    assert.equal(largeDiff(NUMSTAT, 700), undefined)
  })

  it("is flagged over the limit, with its changed lines and files", () => {
    assert.deepEqual(largeDiff(NUMSTAT, 669), { lines: 670, files: 3 })
  })

  it("isn't flagged for an empty diff", () => {
    assert.equal(largeDiff("", 0), undefined)
  })
})
