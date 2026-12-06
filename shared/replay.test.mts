import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { resolveFactory } from "./factory.mts"
import { fakeHost } from "./fake-host.mts"
import { replayBranch, replayIssue, reportLines } from "./replay.mts"

const { names } = resolveFactory({}, fakeHost())

describe("replayIssue", () => {
  it("takes the issue you name", () => {
    assert.equal(replayIssue(names, "abc1234", ["67"]), 67)
  })

  it("reads the issue from a factory branch when you name none", () => {
    assert.equal(replayIssue(names, "factory/issue-67", []), 67)
  })

  it("prefers the issue you name over the branch's", () => {
    assert.equal(replayIssue(names, "factory/issue-67", ["92"]), 92)
  })

  it("asks for the issue when the ref names none", () => {
    assert.throws(
      () => replayIssue(names, "abc1234", []),
      /--review abc1234 names no issue: add --issue <n>/
    )
  })

  it("takes one issue", () => {
    assert.throws(
      () => replayIssue(names, "abc1234", ["67", "92"]),
      /--review takes one --issue, got 67, 92/
    )
  })

  it("takes an issue number", () => {
    assert.throws(
      () => replayIssue(names, "abc1234", ["sixty"]),
      /--issue takes issue numbers, got sixty/
    )
  })
})

describe("replayBranch", () => {
  it("names the first replay of an issue", () => {
    assert.equal(
      replayBranch(names, 67, () => false),
      "factory/issue-67-replay-1"
    )
  })

  it("leaves earlier replays alone, to compare them", () => {
    const taken = new Set([
      "factory/issue-67-replay-1",
      "factory/issue-67-replay-2",
    ])
    assert.equal(
      replayBranch(names, 67, (branch) => taken.has(branch)),
      "factory/issue-67-replay-3"
    )
  })
})

describe("reportLines", () => {
  it("lists each criterion's status, the changes and the notes", () => {
    assert.deepEqual(
      reportLines({
        criteria: [
          {
            criterion: "An order stores its total",
            status: "met",
            test: "stores its total",
          },
          { criterion: "Checked in the running app", status: "not-verifiable" },
          { criterion: "Totals round to cents", status: "missing", test: null },
        ],
        changes: ["Fixed the rounding of a negative total."],
        notes: [],
        unfixed: [],
      }),
      [
        "Criteria:",
        "  ✓ An order stores its total (stores its total)",
        "  ? Checked in the running app: not verifiable in the sandbox",
        "  ✗ Totals round to cents: missing",
        "Changes:",
        "  - Fixed the rounding of a negative total.",
        "Notes: none",
        "Left unfixed: none",
      ]
    )
  })

  it("lists each finding left unfixed with its reason", () => {
    assert.deepEqual(
      reportLines({
        criteria: [],
        changes: [],
        notes: [],
        unfixed: [
          {
            finding: "A negative total rounds away from zero.",
            reason: "The issue doesn't cover negative totals.",
          },
        ],
      }).slice(-2),
      [
        "Left unfixed:",
        "  - A negative total rounds away from zero. Why: The issue doesn't cover negative totals.",
      ]
    )
  })
})
