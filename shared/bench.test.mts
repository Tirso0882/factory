import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  type CaseResult,
  benchLogFile,
  benchReport,
  benchTable,
  caseUsage,
  ensureCommit,
  parseCase,
  pickCases,
  runProbes,
} from "./bench.mts"

const COMMIT = "534419aef6d9cbef674d242097366c1efe5ec8c6"

const caseJson = (fields: Record<string, unknown> = {}) =>
  JSON.stringify({
    issue: 98,
    commit: COMMIT,
    fetch: "pull/100/head",
    probes: [
      { name: "backticks", command: "node --test probe.test.mts" },
      { name: "no bullets", command: "node --test other.test.mts" },
    ],
    ...fields,
  })

describe("parseCase", () => {
  it("reads the issue, the commit, how to fetch it and the probes", () => {
    assert.deepEqual(parseCase(caseJson()), {
      issue: 98,
      commit: COMMIT,
      fetch: "pull/100/head",
      probes: [
        { name: "backticks", command: "node --test probe.test.mts" },
        { name: "no bullets", command: "node --test other.test.mts" },
      ],
    })
  })

  it("takes a case whose commit needs no fetching", () => {
    assert.equal(parseCase(caseJson({ fetch: undefined })).fetch, undefined)
  })

  it("says what isn't JSON", () => {
    assert.throws(
      () => parseCase("{ issue: 98"),
      /^Error: case\.json isn't JSON/
    )
  })

  it("names each field that's wrong", () => {
    assert.throws(
      () => parseCase(caseJson({ issue: "98", probes: [] })),
      (error: Error) =>
        /^case\.json is invalid: /.test(error.message) &&
        error.message.includes("issue:") &&
        error.message.includes("probes:")
    )
  })

  it("wants a commit as a hex SHA, not a branch name", () => {
    assert.throws(
      () => parseCase(caseJson({ commit: "factory/issue-98" })),
      /commit: .*SHA/
    )
  })

  it("wants each probe's name to be its own", () => {
    assert.throws(
      () =>
        parseCase(
          caseJson({
            probes: [
              { name: "same", command: "true" },
              { name: "same", command: "false" },
            ],
          })
        ),
      /probes: two probes are named same/
    )
  })
})

describe("pickCases", () => {
  it("runs every case, in name order", () => {
    assert.deepEqual(pickCases(["issue-98", "issue-12"]), [
      "issue-12",
      "issue-98",
    ])
  })

  it("runs the one case you name", () => {
    assert.deepEqual(pickCases(["issue-98", "issue-12"], "issue-98"), [
      "issue-98",
    ])
  })

  it("names the cases there are when yours isn't one", () => {
    assert.throws(
      () => pickCases(["issue-98", "issue-12"], "issue-7"),
      /factory bench --case issue-7: there's no \.factory\/bench\/issue-7\/\. The cases: issue-12, issue-98\./
    )
  })

  it("says how to add a case when there's none", () => {
    assert.throws(
      () => pickCases([]),
      /There's no bench case: add a folder to \.factory\/bench\/ with a case\.json/
    )
  })
})

describe("caseUsage", () => {
  it("adds up the sessions' cost, tokens and turns", () => {
    assert.deepEqual(
      caseUsage([
        {
          subject: "#98",
          role: "reviewer",
          id: "a",
          costUsd: 1.2,
          turns: 30,
          tokens: 1300000,
        },
        {
          subject: "#98",
          role: "reviewer",
          id: "b",
          costUsd: 0.13,
          turns: 2,
          tokens: 100000,
        },
      ]),
      { costUsd: 1.33, tokens: 1400000, turns: 32, sessions: 2, unknown: 0 }
    )
  })

  it("counts a session with no result line as unknown", () => {
    assert.deepEqual(caseUsage([{ subject: "#98", role: "reviewer" }]), {
      costUsd: 0,
      tokens: 0,
      turns: 0,
      sessions: 1,
      unknown: 1,
    })
  })
})

const ran: CaseResult = {
  name: "issue-98",
  status: "ran",
  issue: 98,
  commit: COMMIT,
  branch: "factory/issue-98-replay-1",
  probes: [
    { name: "backticks", caught: true },
    { name: "no bullets", caught: false },
  ],
  checks: [
    { name: "typecheck", exitCode: 0 },
    { name: "test", exitCode: 0 },
  ],
  usage: { costUsd: 1.33, tokens: 1391540, turns: 32, sessions: 1, unknown: 0 },
}

const failed: CaseResult = {
  name: "broken",
  status: "failed",
  error: "case.json is invalid: probes: add at least one probe",
  usage: { costUsd: 0, tokens: 0, turns: 0, sessions: 0, unknown: 0 },
}

describe("benchTable", () => {
  it("gives a row per case and a total", () => {
    assert.deepEqual(benchTable([ran]), [
      "case      caught  checks  cost   tokens  turns",
      "issue-98  1/2     pass    $1.33  1.4M    32",
      "total     1/2             $1.33  1.4M    32",
    ])
  })

  it("says the checks fail when any one does", () => {
    const failing: CaseResult = {
      ...ran,
      checks: [
        { name: "typecheck", exitCode: 0 },
        { name: "test", exitCode: 1 },
      ],
    }
    assert.match(benchTable([failing])[1] ?? "", /^issue-98 +1\/2 +fail /)
  })

  it("marks a failed case and names what went wrong under the table", () => {
    assert.deepEqual(benchTable([ran, failed]), [
      "case      caught  checks  cost   tokens  turns",
      "issue-98  1/2     pass    $1.33  1.4M    32",
      "broken    failed          $0.00  0       0",
      "total     1/2             $1.33  1.4M    32",
      "",
      "✗ broken: case.json is invalid: probes: add at least one probe",
    ])
  })

  it("marks a cost that leaves out a session with no result line", () => {
    const unknown: CaseResult = {
      ...ran,
      usage: { ...ran.usage, sessions: 2, unknown: 1 },
    }
    assert.match(benchTable([unknown])[1] ?? "", / \$1\.33\+\? /)
  })

  it("writes tokens in thousands below a million", () => {
    const small: CaseResult = {
      ...ran,
      usage: { ...ran.usage, tokens: 951200 },
    }
    assert.match(benchTable([small])[1] ?? "", / 951k /)
  })
})

describe("benchReport", () => {
  it("gives each case's results and the total", () => {
    assert.deepEqual(benchReport([ran, failed]), {
      cases: [{ ...ran, checksPass: true }, failed],
      total: {
        caught: 1,
        probes: 2,
        checksPass: 1,
        failed: 1,
        costUsd: 1.33,
        tokens: 1391540,
        turns: 32,
        unknownSessions: 0,
      },
    })
  })
})

describe("benchLogFile", () => {
  it("names the results by when the bench ran", () => {
    assert.equal(
      benchLogFile("/repo/.factory/logs", new Date("2026-12-06T17:05:09.123Z")),
      "/repo/.factory/logs/bench-2026-12-06T17-05-09Z.json"
    )
  })
})

describe("ensureCommit", () => {
  /** A git that has `commits`, and gets `fetched` when it fetches. */
  const fakeGit = (commits: string[], fetched: string[] = []) => {
    const calls: string[][] = []
    const have = new Set(commits)
    const git = (...args: string[]) => {
      calls.push(args)
      if (args[0] === "fetch") {
        for (const commit of fetched) have.add(commit)
        return ""
      }
      const commit = args.at(-1)!.replace(/\^\{commit\}$/, "")
      if (!have.has(commit)) throw new Error(`fatal: Needed a single revision`)
      return COMMIT
    }
    return { git, calls }
  }

  it("leaves a commit that's here alone", () => {
    const { git, calls } = fakeGit([COMMIT])
    ensureCommit(git, parseCase(caseJson()))
    assert.ok(!calls.some(([command]) => command === "fetch"))
  })

  it("fetches what the case names from origin when the commit isn't here", () => {
    const { git, calls } = fakeGit([], [COMMIT])
    ensureCommit(git, parseCase(caseJson()))
    assert.deepEqual(
      calls.find(([command]) => command === "fetch"),
      ["fetch", "--quiet", "--no-tags", "origin", "pull/100/head"]
    )
  })

  it("names what it fetched when origin hasn't got it", () => {
    const git = (...args: string[]) => {
      if (args[0] === "fetch") {
        throw new Error("fatal: couldn't find remote ref pull/100/head")
      }
      throw new Error("fatal: Needed a single revision")
    }
    assert.throws(
      () => ensureCommit(git, parseCase(caseJson())),
      /fetching origin's pull\/100\/head failed: fatal: couldn't find remote ref pull\/100\/head\. Fix fetch in case\.json\./
    )
  })

  it("says the fetch didn't bring the commit", () => {
    const { git } = fakeGit([], [])
    assert.throws(
      () => ensureCommit(git, parseCase(caseJson())),
      /commit 534419aef6d9 isn't in origin's pull\/100\/head: fix fetch or commit in case\.json\./
    )
  })

  it("asks how to fetch a commit that isn't here", () => {
    const { git } = fakeGit([])
    assert.throws(
      () => ensureCommit(git, parseCase(caseJson({ fetch: undefined }))),
      /there's no commit 534419aef6d9 here: add fetch to case\.json, such as "pull\/100\/head"\./
    )
  })
})

describe("runProbes", () => {
  it("counts a probe caught when it exits 0", async () => {
    const exits: Record<string, number> = { fixed: 0, still: 1 }
    const results = await runProbes(
      async (command) => ({ exitCode: exits[command]! }),
      [
        { name: "first", command: "fixed" },
        { name: "second", command: "still" },
      ],
      new AbortController().signal
    )
    assert.deepEqual(results, [
      { name: "first", caught: true },
      { name: "second", caught: false },
    ])
  })
})
