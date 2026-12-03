import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import { createSandbox } from "@ai-hero/sandcastle"
import { bwrap } from "@ai-hero/sandcastle/sandboxes/bwrap"
import { deferClose } from "./deferred-close.mts"

/** Sandboxes that behave as Sandcastle's bwrap ones do: each mounts the
 *  worktree of every sandbox that exists when it opens, so its commands fail
 *  once any of those is removed. `log` records what happened, in order. */
const fakeSandboxes = () => {
  const existing = new Set<string>()
  const log: string[] = []
  const create = (name: string) => async () => {
    const mounted = [...existing]
    existing.add(name)
    log.push(`open ${name}`)
    return {
      worktreePath: name,
      exec: () => {
        const missing = mounted.filter((other) => !existing.has(other))
        return missing.length === 0
          ? "ok"
          : `bwrap: Can't find source path ${missing[0]}`
      },
      // Removing a worktree takes a while, as `git worktree remove` does.
      [Symbol.asyncDispose]: async () => {
        await new Promise((resolve) => setImmediate(resolve))
        existing.delete(name)
        log.push(`remove ${name}`)
      },
    }
  }
  return { create, log }
}

describe("deferClose", () => {
  it("keeps a finished sandbox's worktree while one opened beside it still runs", async () => {
    const { create, log } = fakeSandboxes()
    const open = deferClose()

    const second = await (async () => {
      await using first = await open(create("first"))
      const second = await open(create("second"))
      assert.equal(first.exec(), "ok")
      return second
    })()
    assert.equal(second.exec(), "ok")
    await second[Symbol.asyncDispose]()

    assert.deepEqual(log, [
      "open first",
      "open second",
      "remove first",
      "remove second",
    ])
  })

  it("keeps it too while a sandbox that took the free slot runs", async () => {
    const { create, log } = fakeSandboxes()
    const open = deferClose()

    const second = await open(create("second"))
    const first = await open(create("first"))
    await first[Symbol.asyncDispose]()
    const third = await open(create("third"))
    await second[Symbol.asyncDispose]()
    assert.equal(third.exec(), "ok")
    await third[Symbol.asyncDispose]()

    assert.deepEqual(log, [
      "open second",
      "open first",
      "open third",
      "remove first",
      "remove second",
      "remove third",
    ])
  })

  it("closes the finished ones when the last sandbox fails to open", async () => {
    const { create, log } = fakeSandboxes()
    const open = deferClose()

    const first = await open(create("first"))
    const opening = open(async () => {
      await first[Symbol.asyncDispose]()
      throw new Error("bwrap: setting up uid map: Permission denied")
    })
    await assert.rejects(opening, /Permission denied/)

    assert.deepEqual(log, ["open first", "remove first"])
  })

  it("closes the rest when one fails to close, and doesn't blame the last", async (t) => {
    const errors = t.mock.method(console, "error", () => undefined)
    const { create, log } = fakeSandboxes()
    const open = deferClose()

    const first = await open(async () => ({
      worktreePath: "/repo/.sandcastle/worktrees/first",
      [Symbol.asyncDispose]: async () => {
        throw new Error("fatal: '/repo/.sandcastle/worktrees/first' is locked")
      },
    }))
    const second = await open(create("second"))
    await first[Symbol.asyncDispose]()
    await second[Symbol.asyncDispose]()

    assert.deepEqual(log, ["open second", "remove second"])
    assert.equal(
      errors.mock.calls[0]?.arguments[0],
      "  Couldn't close the sandbox at /repo/.sandcastle/worktrees/first:"
    )
  })

  it("opens a sandbox only once the ones closing are gone", async () => {
    const { create, log } = fakeSandboxes()
    const open = deferClose()

    const first = await open(create("first"))
    const closing = first[Symbol.asyncDispose]()
    const second = await open(create("second"))
    await closing
    assert.equal(second.exec(), "ok")
    await second[Symbol.asyncDispose]()

    assert.deepEqual(log, [
      "open first",
      "remove first",
      "open second",
      "remove second",
    ])
  })
})

/** Whether bwrap can start here (Ubuntu's AppArmor may stop it). */
const bwrapUsable = () => {
  try {
    execFileSync("bwrap", ["--ro-bind", "/", "/", "true"], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

describe(
  "deferClose around the real bwrap()",
  {
    skip:
      process.platform !== "linux" || !bwrapUsable()
        ? "needs a Linux host where bwrap can start"
        : false,
  },
  () => {
    it("lets a ticket still running finish after the one beside it closes", async () => {
      const repo = mkdtempSync(join(tmpdir(), "deferred-close-repo-"))
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" })
      try {
        git("init", "--quiet", "--initial-branch=main")
        git(
          "-c",
          "user.name=test",
          "-c",
          "user.email=test@example.com",
          "commit",
          "--quiet",
          "--allow-empty",
          "--message=init"
        )
        const open = deferClose()
        const make = (branch: string) => () =>
          createSandbox({
            branch,
            sandbox: bwrap({ mounts: [], env: {} }),
            cwd: repo,
          })

        const first = await open(make("repro/first"))
        const second = await open(make("repro/second"))
        await first[Symbol.asyncDispose]()
        const result = await second.exec("git rev-parse --abbrev-ref HEAD")
        await second[Symbol.asyncDispose]()

        assert.equal(result.exitCode, 0, result.stderr)
        assert.equal(result.stdout.trim(), "repro/second")
        assert.equal(
          git("worktree", "list", "--porcelain").match(/^worktree /gm)?.length,
          1
        )
      } finally {
        rmSync(repo, { recursive: true, force: true })
      }
    })
  }
)
