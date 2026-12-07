import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { ReviewReport } from "./answers.mts"
import {
  type Gates,
  autoMergeFor,
  autoMergeSummary,
  repoAutoMergeProblem,
} from "./auto-merge.mts"

const PR = "https://github.com/acme/shop/pull/12"

const MET: ReviewReport = {
  criteria: [
    { criterion: "An order stores its total", status: "met", test: "a" },
    { criterion: "The total shows on the receipt", status: "met", test: "b" },
  ],
  changes: [],
  unfixed: [],
  notes: [],
}

const BODY = [
  "## Summary",
  "",
  "It stores the total.",
  "",
  "CI passed on `abc1234`: [test](https://ci/1)",
  "",
  "Closes #42",
  "",
  "---",
  "",
  "Built by factory.",
].join("\n")

/** The checks CI passed on the branch's head. */
const CHECKS = [{ name: "e2e", url: "https://ci/1" }]

/** Every gate holds. */
const PASSING: Gates = {
  issue: 42,
  report: MET,
  body: BODY,
  checks: CHECKS,
  findings: [],
}

const GATES_PASSED =
  "Every gate passed: the reviewer met every acceptance criterion, nothing is left under Not verified, no weakened check survived, no finding was left unfixed and the diff isn't large. So the factory turned on auto-merge, and GitHub merges this once the branch's protection rules pass."

describe("autoMergeFor", () => {
  it("leaves a pull request alone when the project doesn't turn auto-merge on", () => {
    assert.deepEqual(autoMergeFor(undefined, PR, PASSING), { status: "off" })
  })

  it("turns on auto-merge with the project's method when every gate holds", () => {
    for (const method of ["squash", "merge", "rebase"] as const) {
      assert.deepEqual(autoMergeFor(method, PR, PASSING), {
        status: "merge",
        method,
        command: ["pr", "merge", PR, "--auto", `--${method}`],
        body: `${BODY}\n\n${GATES_PASSED}`,
      })
    }
  })

  it("drops the footer's word that the factory merges nothing from a pull request it auto-merges", () => {
    const body = [
      "It stores the total.",
      "",
      "Closes #42",
      "",
      "---",
      "",
      "Built by [factory](https://github.com/Tirso0882/factory). It merges nothing: review it as you would any pull request.",
    ].join("\n")
    const step = autoMergeFor("squash", PR, { ...PASSING, body })
    assert.equal(
      step.status === "merge" ? step.body : step.status,
      [
        "It stores the total.",
        "",
        "Closes #42",
        "",
        "---",
        "",
        "Built by [factory](https://github.com/Tirso0882/factory).",
        "",
        GATES_PASSED,
      ].join("\n")
    )
  })

  it("leaves a pull request no review gated, as one sent back or updated is", () => {
    assert.deepEqual(
      autoMergeFor("squash", PR, { ...PASSING, report: undefined }),
      { status: "off" }
    )
  })

  describe("the reviewer's report", () => {
    it("holds a pull request with a criterion not verifiable", () => {
      const report: ReviewReport = {
        ...MET,
        criteria: [
          ...MET.criteria,
          { criterion: "Checked by hand", status: "not-verifiable" },
        ],
      }
      assert.deepEqual(autoMergeFor("squash", PR, { ...PASSING, report }), {
        status: "held",
        gate: "1 criterion not verifiable",
      })
    })

    it("holds a pull request with criteria missing, and names both counts", () => {
      const report: ReviewReport = {
        ...MET,
        criteria: [
          { criterion: "A", status: "missing" },
          { criterion: "B", status: "missing" },
          { criterion: "C", status: "not-verifiable" },
        ],
      }
      assert.deepEqual(autoMergeFor("merge", PR, { ...PASSING, report }), {
        status: "held",
        gate: "2 criteria missing, 1 not verifiable",
      })
    })

    it("holds a pull request whose review has no criterion at all", () => {
      const report: ReviewReport = { ...MET, criteria: [] }
      assert.deepEqual(autoMergeFor("squash", PR, { ...PASSING, report }), {
        status: "held",
        gate: "the review lists no acceptance criterion",
      })
    })
  })

  describe("the body's Not verified section", () => {
    const withSection = (...lines: string[]) =>
      BODY.replace(
        "CI passed on",
        ["## Not verified", "", ...lines, "", "CI passed on"].join("\n")
      )

    it("holds a pull request with an unticked Not verified item", () => {
      const body = withSection(
        "- [ ] Checked by hand in the running app",
        "- [x] The `e2e` job passes"
      )
      assert.deepEqual(autoMergeFor("squash", PR, { ...PASSING, body }), {
        status: "held",
        gate: "1 Not verified item",
      })
    })

    it("holds a pull request with a Not verified item that has no box", () => {
      const body = withSection(
        "* Checked by hand",
        "1. Looked at in a browser"
      ).replace("## Not verified", "### Not verified")
      assert.deepEqual(autoMergeFor("squash", PR, { ...PASSING, body }), {
        status: "held",
        gate: "2 Not verified items",
      })
    })

    it("passes a section whose every item CI ticked", () => {
      const body = withSection("- [x] The `e2e` job passes")
      assert.equal(
        autoMergeFor("squash", PR, { ...PASSING, body }).status,
        "merge"
      )
    })

    it("holds a pull request whose writer ticked an item no check CI ran covers", () => {
      const body = withSection(
        "- [x] Checked by hand in the running app",
        "- [x] The `migrate` job passes"
      )
      assert.deepEqual(autoMergeFor("squash", PR, { ...PASSING, body }), {
        status: "held",
        gate: "2 Not verified items",
      })
    })

    it("reads no item outside the section, nor the words in other text", () => {
      const body = BODY.replace(
        "It stores the total.",
        [
          "It stores the total. Not verified: nothing.",
          "",
          "- [ ] a task list in the summary",
          "",
          "```markdown",
          "## Not verified",
          "",
          "- [ ] an example in a fence",
          "```",
          "",
          "The `## Not verified` heading lists nothing.",
          "",
          "## Not verified items",
          "",
          "- [ ] a heading in other words",
        ].join("\n")
      )
      assert.equal(
        autoMergeFor("squash", PR, { ...PASSING, body }).status,
        "merge"
      )
    })

    it("ends the section at the next heading, rule or closing line", () => {
      const body = BODY.replace(
        "Closes #42",
        "## Not verified\n\nCloses #42\n\n- [ ] after the closing line"
      ).replace("Built by factory.", "- [ ] after the rule")
      assert.equal(
        autoMergeFor("squash", PR, { ...PASSING, body }).status,
        "merge"
      )
    })
  })

  it("holds a pull request with a weakened check that survived", () => {
    const findings = [
      { file: "a.test.mts", line: 3, text: "it.skip(", problem: "a skip" },
    ]
    assert.deepEqual(autoMergeFor("squash", PR, { ...PASSING, findings }), {
      status: "held",
      gate: "1 weakened check",
    })
  })

  it("holds a pull request whose reviewer left a finding unfixed", () => {
    const report: ReviewReport = {
      ...MET,
      unfixed: [
        { finding: "The route has no rate limit.", reason: "Out of scope." },
      ],
    }
    assert.deepEqual(autoMergeFor("squash", PR, { ...PASSING, report }), {
      status: "held",
      gate: "1 finding left unfixed",
    })
  })

  it("counts the findings the reviewer left unfixed", () => {
    const report: ReviewReport = {
      ...MET,
      unfixed: [
        { finding: "The route has no rate limit.", reason: "Out of scope." },
        { finding: "The name reads oddly.", reason: "A judgement call." },
      ],
    }
    assert.deepEqual(autoMergeFor("squash", PR, { ...PASSING, report }), {
      status: "held",
      gate: "2 findings left unfixed",
    })
  })

  it("holds for a finding left unfixed after a weakened check and before a large diff", () => {
    const report: ReviewReport = {
      ...MET,
      unfixed: [
        { finding: "The route has no rate limit.", reason: "Out of scope." },
      ],
    }
    const findings = [
      { file: "a.test.mts", line: 3, text: "it.skip(", problem: "a skip" },
    ]
    const largeDiff = { lines: 900, files: 12 }
    assert.deepEqual(
      autoMergeFor("squash", PR, { ...PASSING, report, findings, largeDiff }),
      { status: "held", gate: "1 weakened check" }
    )
    assert.deepEqual(
      autoMergeFor("squash", PR, { ...PASSING, report, largeDiff }),
      { status: "held", gate: "1 finding left unfixed" }
    )
  })

  it("holds a pull request whose diff is flagged as large", () => {
    const largeDiff = { lines: 900, files: 12 }
    assert.deepEqual(autoMergeFor("squash", PR, { ...PASSING, largeDiff }), {
      status: "held",
      gate: "a large diff, 900 changed lines in 12 files, lockfiles left out",
    })
  })

  it("names the first gate that held it when several do", () => {
    const report: ReviewReport = {
      ...MET,
      criteria: [{ criterion: "A", status: "not-verifiable" }],
    }
    const held = autoMergeFor("squash", PR, {
      issue: 42,
      report,
      body: BODY,
      checks: CHECKS,
      findings: [{ file: "x.test.mts", problem: "a deleted test file" }],
      largeDiff: { lines: 900, files: 12 },
    })
    assert.deepEqual(held, {
      status: "held",
      gate: "1 criterion not verifiable",
    })
  })
})

describe("autoMergeSummary", () => {
  it("names the gate that held a pull request it left", () => {
    assert.equal(
      autoMergeSummary(42, {
        status: "held",
        gate: "1 criterion not verifiable",
      }),
      "#42: left for you: 1 criterion not verifiable"
    )
  })

  it("names a finding left unfixed as the gate that held a pull request", () => {
    const report: ReviewReport = {
      ...MET,
      unfixed: [
        { finding: "The route has no rate limit.", reason: "Out of scope." },
      ],
    }
    const step = autoMergeFor("squash", PR, { ...PASSING, report })
    assert.equal(
      step.status === "held" ? autoMergeSummary(42, step) : step.status,
      "#42: left for you: 1 finding left unfixed"
    )
  })

  it("says which pull requests it turned auto-merge on for, and how", () => {
    assert.equal(
      autoMergeSummary(42, { status: "on", method: "rebase" }),
      "#42: every gate passed, auto-merge on (rebase)"
    )
  })

  it("says nothing when auto-merge is off", () => {
    assert.equal(autoMergeSummary(42, { status: "off" }), undefined)
  })
})

describe("repoAutoMergeProblem", () => {
  it("names the repo setting to turn on when the repo doesn't allow auto-merge", () => {
    assert.equal(
      repoAutoMergeProblem("squash", { allow_auto_merge: false }),
      'autoMerge: the repo doesn\'t allow auto-merge. Turn on "Allow auto-merge" in its Settings, under General, or leave autoMerge out.'
    )
  })

  it("names the setting when GitHub doesn't say, as for a token without admin access", () => {
    assert.match(
      repoAutoMergeProblem("squash", {}) ?? "",
      /"Allow auto-merge"/u
    )
  })

  it("passes a repo that allows auto-merge, or a project that leaves it off", () => {
    assert.equal(
      repoAutoMergeProblem("merge", { allow_auto_merge: true }),
      undefined
    )
    assert.equal(
      repoAutoMergeProblem(undefined, { allow_auto_merge: false }),
      undefined
    )
  })
})
