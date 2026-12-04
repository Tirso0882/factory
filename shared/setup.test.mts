import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, it } from "node:test"
import { SandboxSetupError, runSetupSteps } from "./setup.mts"

type Exec = { exitCode: number; stdout?: string; stderr?: string }

/** A sandbox whose `exec` answers by the command it wraps, and logs calls. */
const fakeBox = (answers: Record<string, Exec> = {}) => {
  const calls: string[] = []
  return {
    calls,
    exec: async (command: string) => {
      calls.push(command)
      const step = Object.keys(answers).find((k) => command.includes(k))
      const answer = step === undefined ? { exitCode: 0 } : answers[step]!
      return { stdout: "", stderr: "", ...answer }
    },
  }
}

const never = new AbortController().signal

const scratch = mkdtempSync(join(tmpdir(), "setup-test-"))
after(() => rmSync(scratch, { recursive: true, force: true }))

/** A PATH that has the tools the steps use but no `timeout`, as on macOS. */
const noTimeout = join(scratch, "bin")
execFileSync("mkdir", ["-p", noTimeout])
for (const tool of ["sh", "bash", "date", "sleep", "touch"]) {
  const real = execFileSync("sh", ["-c", `command -v ${tool}`], {
    encoding: "utf8",
  }).trim()
  symlinkSync(real, join(noTimeout, tool))
}

/** A sandbox that runs each command in a real `shell`, with `path`. */
const shellBox = (shell: string, path = process.env["PATH"] ?? "") => ({
  exec: (command: string) =>
    new Promise<{ exitCode: number; stdout: string; stderr: string }>(
      (resolve) => {
        execFile(
          shell,
          ["-c", command],
          { env: { ...process.env, PATH: path, STEP_VALUE: "from env" } },
          (error, stdout, stderr) =>
            resolve({
              exitCode: error === null ? 0 : Number(error.code),
              stdout,
              stderr,
            })
        )
      }
    ),
})

/** Linux's coreutils `timeout`, and the watchdog where there's none, under
 *  bash: macOS's sh. */
const deadlineBoxes = () => [
  { host: "with timeout", box: shellBox("sh") },
  { host: "without timeout, bash", box: shellBox("bash", noTimeout) },
]

/** Those, and the watchdog under a shell with no job control (dash, which is
 *  Ubuntu's sh): it can't end what a step started, but runs the step. */
const realBoxes = () => [
  ...deadlineBoxes(),
  { host: "without timeout, sh", box: shellBox("sh", noTimeout) },
]

describe("runSetupSteps", () => {
  it("runs each step as sh would, its quotes and variables intact", async () => {
    await Promise.all(
      realBoxes().map(({ host, box }) =>
        assert.rejects(
          runSetupSteps(
            box,
            [{ command: `printf '%s|' 'a b' "$STEP_VALUE"; exit 3` }],
            never
          ),
          (error: Error) => {
            assert.equal(
              error.message,
              [
                `Sandbox setup failed: \`printf '%s|' 'a b' "$STEP_VALUE"; exit 3\` exited 3.`,
                `--- printf '%s|' 'a b' "$STEP_VALUE"; exit 3`,
                "a b|from env|",
              ].join("\n"),
              host
            )
            return true
          }
        )
      )
    )
  })

  it("passes a step that succeeds, on every host", async () => {
    await Promise.all(
      realBoxes().map(({ box }) =>
        runSetupSteps(
          box,
          [{ command: "test 1 = 1", timeoutSeconds: 5 }],
          never
        )
      )
    )
  })

  it("ends a step at its deadline and says it timed out", async () => {
    await Promise.all(
      deadlineBoxes().map(({ host, box }) =>
        assert.rejects(
          runSetupSteps(
            box,
            [{ command: "sleep 9", timeoutSeconds: 1 }],
            never
          ),
          (error: Error) => {
            assert.equal(
              error.message.split("\n")[0],
              "Sandbox setup failed: `sleep 9` timed out after 1s.",
              host
            )
            return true
          }
        )
      )
    )
  })

  it("ends what a timed-out step started too", async () => {
    await Promise.all(
      deadlineBoxes().map(async ({ host, box }, i) => {
        const marker = join(scratch, `child-${i}`)
        await assert.rejects(
          runSetupSteps(
            box,
            [
              {
                command: `(sleep 2; touch '${marker}') & wait`,
                timeoutSeconds: 1,
              },
            ],
            never
          ),
          /timed out after 1s/
        )
        await new Promise((resolve) => setTimeout(resolve, 2500))
        assert.equal(existsSync(marker), false, host)
      })
    )
  })

  it("throws naming every failed step, after running all of them", async () => {
    const box = fakeBox({
      "uv sync": { exitCode: 2, stderr: "lockfile needs updating" },
      "pnpm install": { exitCode: 1, stdout: "ERR_PNPM_OUTDATED_LOCKFILE" },
    })
    await assert.rejects(
      runSetupSteps(
        box,
        [
          { command: "pnpm install" },
          { command: "uv sync" },
          { command: "chmod 700 $HOME" },
        ],
        never
      ),
      (error: unknown) => {
        assert.ok(error instanceof SandboxSetupError)
        const [first, ...rest] = error.message.split("\n")
        assert.equal(
          first,
          "Sandbox setup failed: `pnpm install` exited 1; `uv sync` exited 2."
        )
        assert.deepEqual(rest, [
          "--- pnpm install",
          "ERR_PNPM_OUTDATED_LOCKFILE",
          "--- uv sync",
          "lockfile needs updating",
        ])
        return true
      }
    )
    assert.equal(box.calls.length, 3)
  })

  it("says a step timed out when timeout ended it", async () => {
    for (const exitCode of [124, 137]) {
      await assert.rejects(
        runSetupSteps(
          fakeBox({ sleep: { exitCode } }),
          [{ command: "sleep 9", timeoutSeconds: 5 }],
          never
        ),
        /Sandbox setup failed: `sleep 9` timed out after 5s\./
      )
    }
  })

  it("keeps only the last lines of a long output", async () => {
    const stdout = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n")
    await assert.rejects(
      runSetupSteps(
        fakeBox({ big: { exitCode: 1, stdout } }),
        [{ command: "big" }],
        never
      ),
      (error: Error) => {
        const lines = error.message.split("\n").slice(2)
        assert.equal(lines.length, 30)
        assert.equal(lines.at(-1), "line 99")
        return true
      }
    )
  })
  it("stops waiting for a step that never returns once the run stops", async () => {
    const commands: string[] = []
    const box = {
      exec: (command: string) => {
        commands.push(command)
        return new Promise<never>(() => {})
      },
    }
    const stop = new AbortController()
    const setup = runSetupSteps(
      box,
      [{ command: "npm ci" }, { command: "uv sync" }],
      stop.signal
    )
    assert.equal(commands.length, 2)
    const reason = new Error("Stopped by Ctrl-C.")
    stop.abort(reason)
    await assert.rejects(setup, (error: unknown) => {
      assert.equal(error, reason)
      return true
    })
  })

  it("starts no step once the run has stopped", async () => {
    const box = fakeBox()
    const reason = new Error("Stopped by Ctrl-C.")
    await assert.rejects(
      runSetupSteps(box, [{ command: "npm ci" }], AbortSignal.abort(reason)),
      (error: unknown) => {
        assert.equal(error, reason)
        return true
      }
    )
    assert.deepEqual(box.calls, [])
  })
})
