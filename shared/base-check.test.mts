import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { baseCheck } from "./base-check.mts"

type Exec = { exitCode: number; stdout?: string; stderr?: string }

/** Sandboxes whose `exec` answers each command from `answers` (exit 0 for
 *  any other), logging every command and every open and close. */
const fakeSandboxes = (answers: Record<string, Exec> = {}) => {
  const log: string[] = []
  const open = async () => {
    log.push("open")
    return {
      exec: async (command: string) => {
        log.push(command)
        return {
          stdout: "",
          stderr: "",
          ...(answers[command] ?? { exitCode: 0 }),
        }
      },
      [Symbol.asyncDispose]: async () => {
        log.push("close")
      },
    }
  }
  return { log, open }
}

const CHECKS = [
  { name: "typecheck", command: "npm run typecheck" },
  { name: "test", command: "npm test" },
]
const SETUP = [{ command: "npm ci" }]

const never = new AbortController().signal

describe("baseCheck", () => {
  it("passes a base whose setup and checks all pass, then closes its sandbox", async () => {
    const { log, open } = fakeSandboxes()
    const check = baseCheck({ open, setup: SETUP, checks: CHECKS })
    await check("abc1234def", never)
    assert.equal(log[0], "open")
    assert.match(log[1]!, /npm ci/u)
    assert.deepEqual(log.slice(2), ["npm run typecheck", "npm test", "close"])
  })

  it("stops the run on a failing check, naming it with the end of its output", async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`)
    const { log, open } = fakeSandboxes({
      "npm test": {
        exitCode: 1,
        stdout: lines.join("\n"),
        stderr: "1 failing",
      },
    })
    const check = baseCheck({ open, setup: SETUP, checks: CHECKS })
    await assert.rejects(check("abc1234def", never), (error: Error) => {
      assert.match(
        error.message,
        /^The test check fails on the base branch at abc1234, so no ticket starts\. Fix it there, then run the factory again\.\n/u
      )
      assert.match(error.message, /## test: exit 1\n/u)
      assert.match(error.message, /line 60\n1 failing$/u)
      assert.doesNotMatch(error.message, /line 21\n/u)
      assert.doesNotMatch(error.message, /typecheck/u)
      return true
    })
    assert.equal(log.at(-1), "close")
  })

  it("opens no sandbox for a project with no checks", async () => {
    const { log, open } = fakeSandboxes()
    await baseCheck({ open, setup: SETUP, checks: [] })("abc1234def", never)
    assert.deepEqual(log, [])
  })

  it("reuses a pass while the base commit is unchanged, and checks a new one", async () => {
    const { log, open } = fakeSandboxes()
    const check = baseCheck({ open, setup: SETUP, checks: CHECKS })
    await check("abc1234def", never)
    await check("abc1234def", never)
    assert.equal(log.filter((entry) => entry === "open").length, 1)
    await check("fed4321cba", never)
    assert.equal(log.filter((entry) => entry === "open").length, 2)
  })
  it("stops at once when the run stops during the setup, and closes its sandbox", async () => {
    const log: string[] = []
    const open = async () => ({
      exec: (command: string) => {
        log.push(command)
        return new Promise<never>(() => {})
      },
      [Symbol.asyncDispose]: async () => {
        log.push("close")
      },
    })
    const stop = new AbortController()
    const check = baseCheck({ open, setup: SETUP, checks: CHECKS })(
      "abc1234def",
      stop.signal
    )
    await new Promise((resolve) => setImmediate(resolve))
    const reason = new Error("Stopped by Ctrl-C.")
    stop.abort(reason)
    await assert.rejects(check, (error: unknown) => {
      assert.equal(error, reason)
      return true
    })
    assert.equal(log.length, 2)
    assert.match(log[0]!, /npm ci/u)
    assert.equal(log[1], "close")
  })
})
