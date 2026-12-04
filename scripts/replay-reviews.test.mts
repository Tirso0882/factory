import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  type Grades,
  parseCases,
  replayedBranch,
  scoreLines,
  scoreReplays,
} from "./replay-reviews.mts"

const cases = [
  {
    issue: 28,
    ref: "6385bbf",
    defects: [
      { id: "node-types", description: "Crashes on a Node global." },
      { id: "dead-path", description: "Names a file that doesn't exist." },
    ],
  },
]

const run = (
  arm: "baseline" | "candidate",
  caught: Record<string, boolean | null>,
  commits: string[] = []
) => ({
  arm,
  issue: 28,
  ref: "6385bbf",
  run: 1,
  branch: `factory/issue-28-replay-${arm === "baseline" ? 1 : 2}`,
  commits,
  report: "",
  caught,
})

const grades = (runs: Grades["runs"]): Grades => ({
  baseline: "main",
  candidate: "abc1234",
  cases,
  runs,
})

describe("parseCases", () => {
  it("reads each case's issue, ref and known defects", () => {
    assert.deepEqual(parseCases(JSON.stringify(cases)), cases)
  })

  it("refuses a case without a defect to catch", () => {
    assert.throws(
      () => parseCases('[{"issue": 28, "ref": "6385bbf", "defects": []}]'),
      /case 1 \(#28\) lists no defects/
    )
  })

  it("refuses two defects with the same id", () => {
    const twice = [
      {
        issue: 28,
        ref: "6385bbf",
        defects: [
          { id: "a", description: "one" },
          { id: "a", description: "two" },
        ],
      },
    ]
    assert.throws(
      () => parseCases(JSON.stringify(twice)),
      /defect id a appears twice/
    )
  })

  it("refuses a case that doesn't name its issue", () => {
    assert.throws(
      () => parseCases('[{"ref": "6385bbf", "defects": []}]'),
      /case 1 needs an issue number/
    )
  })
})

describe("replayedBranch", () => {
  it("finds the branch the replay names in its output", () => {
    const output = [
      "Reading issue #28 done",
      "  #28: reviewing 6385bbf (6385bbf) on factory/issue-28-replay-3",
      "Criteria:",
    ].join("\n")
    assert.equal(replayedBranch(output), "factory/issue-28-replay-3")
  })

  it("finds none in output that stopped before the reviewer ran", () => {
    assert.equal(replayedBranch("--review: there's no commit"), undefined)
  })
})

describe("scoreReplays", () => {
  it("ships the candidate when it catches as many known defects", () => {
    const score = scoreReplays(
      grades([
        run("baseline", { "node-types": true, "dead-path": false }, ["a", "b"]),
        run("candidate", { "node-types": false, "dead-path": true }, ["c"]),
      ])
    )
    assert.equal(score.ships, true)
    assert.deepEqual(score.arms.baseline, {
      caught: 1,
      graded: 2,
      commits: 2,
      runs: 1,
    })
    assert.deepEqual(score.arms.candidate, {
      caught: 1,
      graded: 2,
      commits: 1,
      runs: 1,
    })
  })

  it("holds the candidate back when it catches fewer", () => {
    const score = scoreReplays(
      grades([
        run("baseline", { "node-types": true, "dead-path": true }),
        run("candidate", { "node-types": true, "dead-path": false }),
      ])
    )
    assert.equal(score.ships, false)
    assert.deepEqual(score.missed, ["dead-path"])
  })

  it("refuses to score while a defect is ungraded", () => {
    assert.throws(
      () =>
        scoreReplays(
          grades([
            run("baseline", { "node-types": true, "dead-path": null }),
            run("candidate", { "node-types": true, "dead-path": true }),
          ])
        ),
      /baseline #28 run 1: dead-path isn't graded/
    )
  })

  it("refuses to score without a run of each prompt", () => {
    assert.throws(
      () =>
        scoreReplays(
          grades([run("baseline", { "node-types": true, "dead-path": true })])
        ),
      /no candidate run to score/
    )
  })
})

describe("scoreLines", () => {
  it("says each prompt's catches and commits, and whether the change ships", () => {
    const score = scoreReplays(
      grades([
        run("baseline", { "node-types": true, "dead-path": true }, ["a", "b"]),
        run("candidate", { "node-types": true, "dead-path": false }, ["c"]),
      ])
    )
    assert.deepEqual(scoreLines(score), [
      "baseline (main): caught 2 of 2 known defects, 2 reviewer commits over 1 run",
      "candidate (abc1234): caught 1 of 2 known defects, 1 reviewer commit over 1 run",
      "Missed by the candidate where the baseline caught it: dead-path",
      "Doesn't ship: the candidate catches fewer known defects than the baseline.",
    ])
  })
})
