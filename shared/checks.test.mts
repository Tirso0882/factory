import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  checkResultsText,
  passedChecks,
  untilChecksPass,
  untilCiPasses,
} from "./checks.mts"
import { TicketFailure } from "./failures.mts"

type Exec = { exitCode: number; stdout?: string; stderr?: string }

/** A sandbox whose `exec` answers each command from its queue of answers,
 *  the last one again once the queue runs out, and logs the calls. */
const fakeBox = (answers: Record<string, Exec[]>) => {
  const calls: string[] = []
  return {
    calls,
    exec: async (command: string) => {
      calls.push(command)
      const queue = answers[command] ?? [{ exitCode: 0 }]
      const answer = queue.length > 1 ? queue.shift()! : queue[0]!
      return { stdout: "", stderr: "", ...answer }
    },
  }
}

const CHECKS = [
  { name: "typecheck", command: "npm run typecheck" },
  { name: "test", command: "npm test" },
]

const never = new AbortController().signal

/** A branch that weakens no check. */
const noDiff = () => ""

describe("untilChecksPass", () => {
  it("runs every check in order and asks for no fix when they pass", async () => {
    const box = fakeBox({})
    const fixes: string[] = []
    await untilChecksPass(box, CHECKS, 2, never, noDiff, async (failure) => {
      fixes.push(failure)
      return true
    })
    assert.deepEqual(box.calls, ["npm run typecheck", "npm test"])
    assert.deepEqual(fixes, [])
  })

  it("returns the results of the run that passed, for the pull request's evidence", async () => {
    const box = fakeBox({
      "npm run typecheck": [{ exitCode: 0, stdout: "tsc: no errors" }],
      "npm test": [
        { exitCode: 1, stdout: "not ok 1 - adds" },
        { exitCode: 0, stdout: "ok 1 - adds", stderr: "# pass 1" },
      ],
    })
    const { results } = await untilChecksPass(
      box,
      CHECKS,
      2,
      never,
      noDiff,
      async () => true
    )
    assert.deepEqual(results, [
      { name: "typecheck", exitCode: 0, output: "tsc: no errors" },
      { name: "test", exitCode: 0, output: "ok 1 - adds\n# pass 1" },
    ])
  })

  it("hands a failing check's name and output to the fix, then runs the checks again", async () => {
    const box = fakeBox({
      "npm test": [
        { exitCode: 1, stdout: "not ok 1 - adds", stderr: "1 failing" },
        { exitCode: 0 },
      ],
    })
    const fixes: string[] = []
    await untilChecksPass(box, CHECKS, 2, never, noDiff, async (failure) => {
      fixes.push(failure)
      return true
    })
    assert.equal(fixes.length, 1)
    assert.match(fixes[0]!, /## test: exit 1/u)
    assert.match(fixes[0]!, /not ok 1 - adds\n1 failing/u)
    assert.doesNotMatch(fixes[0]!, /typecheck/u)
    assert.deepEqual(box.calls, [
      "npm run typecheck",
      "npm test",
      "npm run typecheck",
      "npm test",
    ])
  })

  it("hands the ticket to a person, naming the check, when the fixes run out", async () => {
    const box = fakeBox({ "npm test": [{ exitCode: 1 }] })
    let fixes = 0
    await assert.rejects(
      untilChecksPass(box, CHECKS, 2, never, noDiff, async () => {
        fixes++
        return true
      }),
      (error: Error) => {
        assert.ok(error instanceof TicketFailure)
        assert.equal(
          error.message,
          "The test check still fails after 2 fix attempts."
        )
        return true
      }
    )
    assert.equal(fixes, 2)
  })

  it("names every check that still fails", async () => {
    const box = fakeBox({
      "npm run typecheck": [{ exitCode: 2 }],
      "npm test": [{ exitCode: 1 }],
    })
    await assert.rejects(
      untilChecksPass(box, CHECKS, 0, never, noDiff, async () => true),
      {
        message:
          "The typecheck and test checks still fail after 0 fix attempts.",
      }
    )
  })

  it("keeps the end of a long output, capped per check and in total", async () => {
    const long = `start ${"x".repeat(20_000)} end`
    const checks = ["a", "b", "c", "d", "e"].map((name) => ({
      name,
      command: `check ${name}`,
    }))
    const box = fakeBox(
      Object.fromEntries(
        checks.map(({ command }) => [
          command,
          [{ exitCode: 1, stdout: long }, { exitCode: 0 }],
        ])
      )
    )
    let failure = ""
    await untilChecksPass(box, checks, 1, never, noDiff, async (text) => {
      failure = text
      return true
    })
    assert.ok(failure.length <= 40_000)
    assert.doesNotMatch(failure, /start/u)
    assert.match(failure, /end$/u)
    assert.match(failure, /## e: exit 1/u)
  })

  /** A branch diff that adds an unexplained `@ts-ignore` to src/a.ts:3. */
  const WEAKENED = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,2 +1,3 @@",
    " const a = 1",
    " const b = 2",
    "+// @ts-ignore",
  ].join("\n")

  it("hands a weakened check to the fix with its file and line, as a failed check", async () => {
    const box = fakeBox({})
    const diffs = [WEAKENED, ""]
    const fixes: string[] = []
    const { findings: left } = await untilChecksPass(
      box,
      CHECKS,
      2,
      never,
      () => diffs.shift()!,
      async (failure) => {
        fixes.push(failure)
        return true
      }
    )
    assert.equal(fixes.length, 1)
    assert.match(fixes[0]!, /## Weakened checks/u)
    assert.match(
      fixes[0]!,
      /- src\/a\.ts:3: a @ts-ignore with no comment saying why: `\/\/ @ts-ignore`/u
    )
    assert.doesNotMatch(fixes[0]!, /exit/u)
    assert.deepEqual(left, [])
  })

  it("hands over the failed checks and the weakened checks together", async () => {
    const box = fakeBox({ "npm test": [{ exitCode: 1 }, { exitCode: 0 }] })
    const diffs = [WEAKENED, ""]
    const fixes: string[] = []
    await untilChecksPass(
      box,
      CHECKS,
      2,
      never,
      () => diffs.shift()!,
      async (failure) => {
        fixes.push(failure)
        return true
      }
    )
    assert.match(fixes[0]!, /## test: exit 1[\s\S]*## Weakened checks/u)
  })

  it("returns a weakened check that survives the fix attempts, rather than failing the ticket", async () => {
    let fixes = 0
    const { findings: left } = await untilChecksPass(
      fakeBox({}),
      CHECKS,
      2,
      never,
      () => WEAKENED,
      async () => {
        fixes++
        return true
      }
    )
    assert.equal(fixes, 2)
    assert.deepEqual(left, [
      {
        file: "src/a.ts",
        line: 3,
        text: "// @ts-ignore",
        problem: "a @ts-ignore with no comment saying why",
      },
    ])
  })

  it("returns a weakened check the implementer leaves as it is", async () => {
    let fixes = 0
    const { findings: left } = await untilChecksPass(
      fakeBox({}),
      CHECKS,
      2,
      never,
      () => WEAKENED,
      async () => {
        fixes++
        return false
      }
    )
    assert.equal(fixes, 1)
    assert.equal(left.length, 1)
  })

  it("hands the ticket to a person when the implementer commits no fix for a failed check", async () => {
    await assert.rejects(
      untilChecksPass(
        fakeBox({ "npm test": [{ exitCode: 1 }] }),
        CHECKS,
        2,
        never,
        noDiff,
        async () => false
      ),
      (error: Error) => {
        assert.ok(error instanceof TicketFailure)
        assert.equal(
          error.message,
          "The checks failed, and the implementer committed no fix."
        )
        return true
      }
    )
  })

  it("stops when the ticket is stopped", async () => {
    const stop = new AbortController()
    const box = {
      exec: () => {
        stop.abort(new Error("stopped"))
        return new Promise<never>(() => {})
      },
    }
    await assert.rejects(
      untilChecksPass(box, CHECKS, 2, stop.signal, noDiff, async () => true),
      { message: "stopped" }
    )
  })
})

describe("checkResultsText", () => {
  it("shows each check's exit code and the last 40 lines of its output", () => {
    const text = checkResultsText([
      { name: "typecheck", exitCode: 0, output: "" },
      {
        name: "test",
        exitCode: 0,
        output: Array.from({ length: 41 }, (_, i) => `line ${i + 1}`).join(
          "\n"
        ),
      },
    ])
    assert.equal(
      text,
      `## typecheck: exit 0

(no output)

## test: exit 0

line 2
line 3
line 4
line 5
line 6
line 7
line 8
line 9
line 10
line 11
line 12
line 13
line 14
line 15
line 16
line 17
line 18
line 19
line 20
line 21
line 22
line 23
line 24
line 25
line 26
line 27
line 28
line 29
line 30
line 31
line 32
line 33
line 34
line 35
line 36
line 37
line 38
line 39
line 40
line 41`
    )
  })
})

describe("passedChecks", () => {
  it("takes the configured checks whose run exited 0", () => {
    const checks = [
      { name: "typecheck", command: "pnpm typecheck" },
      { name: "test", command: "pnpm test" },
      { name: "e2e", command: "pnpm e2e" },
    ]

    assert.deepEqual(
      passedChecks(checks, [
        { name: "typecheck", exitCode: 2, output: "" },
        { name: "test", exitCode: 0, output: "# pass 12" },
      ]),
      [{ name: "test", command: "pnpm test" }]
    )
  })
})

describe("untilCiPasses", () => {
  /** A branch diff that adds `line` to src/a.ts, as its line 3. */
  const adding = (...lines: string[]) =>
    [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      `@@ -1,2 +1,${2 + lines.length} @@`,
      " const a = 1",
      " const b = 2",
      ...lines.map((line) => `+${line}`),
    ].join("\n")
  const IGNORE = {
    file: "src/a.ts",
    line: 3,
    text: "// @ts-ignore",
    problem: "a @ts-ignore with no comment saying why",
  }
  const SKIP = {
    file: "src/a.ts",
    line: 4,
    text: 'it.skip("adds", () => {})',
    problem: "a skipped test",
  }
  const passed = async () => ({ passed: true as const, checks: [] })
  const failed = (log: string) => async () => ({ passed: false as const, log })

  it("scans what a CI fix commits, and hands a finding back with its file and line", async () => {
    const results = [failed("not ok 1 - adds"), passed, passed]
    const diffs = ["", adding("// @ts-ignore"), ""]
    const fixes: string[] = []
    const left = await untilCiPasses(
      2,
      [],
      () => results.shift()!(),
      () => diffs.shift()!,
      async (failure) => {
        fixes.push(failure)
        return true
      }
    )
    assert.equal(fixes.length, 2)
    assert.equal(fixes[0], "CI failed on the pushed branch.\n\nnot ok 1 - adds")
    assert.match(
      fixes[1]!,
      /^## Weakened checks[\s\S]*- src\/a\.ts:3: a @ts-ignore with no comment saying why: `\/\/ @ts-ignore`$/u
    )
    assert.deepEqual(left, [])
  })

  it("scans what a review addresser session committed before CI's first answer", async () => {
    const fixes: string[] = []
    const diffs = [adding("// @ts-ignore"), ""]
    await untilCiPasses(
      2,
      [],
      passed,
      () => diffs.shift()!,
      async (failure) => {
        fixes.push(failure)
        return true
      }
    )
    assert.equal(fixes.length, 1)
    assert.match(fixes[0]!, /## Weakened checks/u)
  })

  it("hands back only the findings the pull request doesn't list yet", async () => {
    const fixes: string[] = []
    const diffs = [adding("// @ts-ignore", 'it.skip("adds", () => {})')]
    const left = await untilCiPasses(
      2,
      [IGNORE],
      passed,
      () => diffs[0]!,
      async (failure) => {
        fixes.push(failure)
        return true
      }
    )
    assert.equal(fixes.length, 2)
    assert.match(fixes[0]!, /a skipped test/u)
    assert.doesNotMatch(fixes[0]!, /@ts-ignore/u)
    assert.deepEqual(left, [IGNORE, SKIP])
  })

  it("asks for no fix when CI passes and the branch adds only listed findings", async () => {
    let fixes = 0
    const left = await untilCiPasses(
      2,
      [IGNORE],
      passed,
      () => adding("// @ts-ignore"),
      async () => {
        fixes++
        return true
      }
    )
    assert.equal(fixes, 0)
    assert.deepEqual(left, [IGNORE])
  })

  it("hands CI's failure and the new findings over together", async () => {
    const results = [failed("not ok 1 - adds"), passed]
    const diffs = [adding("// @ts-ignore"), ""]
    const fixes: string[] = []
    await untilCiPasses(
      2,
      [],
      () => results.shift()!(),
      () => diffs.shift()!,
      async (failure) => {
        fixes.push(failure)
        return true
      }
    )
    assert.match(
      fixes[0]!,
      /^CI failed on the pushed branch\.\n\nnot ok 1 - adds\n\n## Weakened checks/u
    )
  })

  it("returns a new finding the implementer leaves as it is, rather than failing the ticket", async () => {
    let fixes = 0
    const left = await untilCiPasses(
      2,
      [],
      passed,
      () => adding("// @ts-ignore"),
      async () => {
        fixes++
        return false
      }
    )
    assert.equal(fixes, 1)
    assert.deepEqual(left, [IGNORE])
  })

  it("returns a new finding that survives the fix attempts", async () => {
    let fixes = 0
    const left = await untilCiPasses(
      2,
      [],
      passed,
      () => adding("// @ts-ignore"),
      async () => {
        fixes++
        return true
      }
    )
    assert.equal(fixes, 2)
    assert.deepEqual(left, [IGNORE])
  })

  it("hands the ticket to a person when CI still fails after the fix attempts", async () => {
    await assert.rejects(
      untilCiPasses(2, [], failed("not ok"), noDiff, async () => true),
      (error: Error) => {
        assert.ok(error instanceof TicketFailure)
        assert.equal(error.message, "CI still fails after 2 fix attempts.")
        return true
      }
    )
  })

  it("hands the ticket to a person when the implementer commits no fix for CI", async () => {
    await assert.rejects(
      untilCiPasses(2, [], failed("not ok"), noDiff, async () => false),
      (error: Error) => {
        assert.ok(error instanceof TicketFailure)
        assert.equal(
          error.message,
          "CI failed, and the implementer committed no fix."
        )
        return true
      }
    )
  })
})
