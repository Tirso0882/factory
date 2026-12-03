import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { untilChecksPass } from "./checks.mts"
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

describe("untilChecksPass", () => {
  it("runs every check in order and asks for no fix when they pass", async () => {
    const box = fakeBox({})
    const fixes: string[] = []
    await untilChecksPass(box, CHECKS, 2, never, async (failure) => {
      fixes.push(failure)
    })
    assert.deepEqual(box.calls, ["npm run typecheck", "npm test"])
    assert.deepEqual(fixes, [])
  })

  it("hands a failing check's name and output to the fix, then runs the checks again", async () => {
    const box = fakeBox({
      "npm test": [
        { exitCode: 1, stdout: "not ok 1 - adds", stderr: "1 failing" },
        { exitCode: 0 },
      ],
    })
    const fixes: string[] = []
    await untilChecksPass(box, CHECKS, 2, never, async (failure) => {
      fixes.push(failure)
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
      untilChecksPass(box, CHECKS, 2, never, async () => {
        fixes++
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
      untilChecksPass(box, CHECKS, 0, never, async () => {}),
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
    await untilChecksPass(box, checks, 1, never, async (text) => {
      failure = text
    })
    assert.ok(failure.length <= 40_000)
    assert.doesNotMatch(failure, /start/u)
    assert.match(failure, /end$/u)
    assert.match(failure, /## e: exit 1/u)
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
      untilChecksPass(box, CHECKS, 2, stop.signal, async () => {}),
      { message: "stopped" }
    )
  })
})
