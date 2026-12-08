import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import {
  type BindMountCreateOptions,
  type BindMountSandboxProvider,
  createBindMountSandboxProvider,
  createSandbox,
} from "@ai-hero/sandcastle"
import { bwrap } from "@ai-hero/sandcastle/sandboxes/bwrap"
import { checkPlan } from "./factory.mts"
import { envOutOfArgv } from "./sandbox-env.mts"
import { tempRepo, withoutBwrap } from "./test-repo.mts"

/** A value no shell quoting gets right by accident. */
const TRICKY = `it's "$HOME" \`id\` \\ ${"\n"}second line`

/** Run `use` on a sandbox from `provider` in a throwaway repo. */
const inSandbox = async <T,>(
  provider: BindMountSandboxProvider,
  use: (box: Awaited<ReturnType<typeof createSandbox>>) => Promise<T>
) => {
  const repo = tempRepo()
  try {
    await using box = await createSandbox({
      branch: "sandbox-env-test",
      sandbox: provider,
      cwd: repo,
    })
    return await use(box)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
}

/** A stand-in for bwrap(), with `env` as its provider env: each exec is
 *  `sh -c` in the worktree with only HOME, PATH and TMPDIR set, as in a sandbox that
 *  was given no env. Its home and umask are what bwrap() gives on a host whose
 *  umask is 002: group-writable. It records what create() was given. */
const fakeProvider = (env: Record<string, string>) => {
  const created: BindMountCreateOptions[] = []
  const provider = createBindMountSandboxProvider({
    name: "fake",
    env,
    create: async (options) => {
      created.push(options)
      const home = mkdtempSync(join(tmpdir(), "sandbox-env-home-"))
      chmodSync(home, 0o775)
      return {
        worktreePath: options.worktreePath,
        exec: async (
          command: string,
          opts?: { cwd?: string; stdin?: string }
        ) => {
          const result = spawnSync("sh", ["-c", `umask 002\n${command}`], {
            cwd: opts?.cwd ?? options.worktreePath,
            env: {
              HOME: home,
              PATH: process.env["PATH"],
              TMPDIR: "/sandbox-tmp",
            },
            input: opts?.stdin ?? "",
            encoding: "utf8",
          })
          return {
            stdout: result.stdout,
            stderr: result.stderr,
            exitCode: result.status ?? 1,
          }
        },
        copyFileIn: async () => undefined,
        copyFileOut: async () => undefined,
        close: async () => rmSync(home, { recursive: true, force: true }),
      }
    },
  })
  return { provider, created }
}

describe("envOutOfArgv", () => {
  it("gives the inner sandbox no env, yet its commands see every variable", async () => {
    const { provider, created } = fakeProvider({
      TRICKY,
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-value-123",
    })
    const result = await inSandbox(envOutOfArgv(provider), (box) =>
      box.exec(`printf '%s|%s' "$TRICKY" "$CLAUDE_CODE_OAUTH_TOKEN"`)
    )
    assert.deepEqual(
      created.map((options) => options.env),
      [{}]
    )
    assert.equal(result.exitCode, 0, result.stderr)
    assert.equal(result.stdout, `${TRICKY}|oauth-value-123`)
  })

  it("leaves the sandbox's own TMPDIR in place, as bwrap() did", async () => {
    const { provider } = fakeProvider({ TMPDIR: "/elsewhere" })
    const result = await inSandbox(envOutOfArgv(provider), (box) =>
      box.exec(`printf '%s' "$TMPDIR"`)
    )
    assert.equal(result.stdout, "/sandbox-tmp")
  })

  it("makes the sandbox's home private (0700)", async () => {
    const { provider } = fakeProvider({})
    const mode = await inSandbox(envOutOfArgv(provider), async (box) => {
      const home = await box.exec(`printf '%s' "$HOME"`)
      return statSync(home.stdout).mode & 0o777
    })
    assert.equal(mode, 0o700)
  })

  it("keeps a folder a command makes under the home private", async () => {
    const { provider } = fakeProvider({})
    const modes = await inSandbox(envOutOfArgv(provider), async (box) => {
      await box.exec(`mkdir -p "$HOME/.cache/x"`)
      const home = (await box.exec(`printf '%s' "$HOME"`)).stdout
      return [".cache", ".cache/x"].map(
        (dir) => statSync(join(home, dir)).mode & 0o777
      )
    })
    assert.deepEqual(modes, [0o700, 0o700])
  })

  it("keeps the command's own stdin and exit code", async () => {
    const { provider } = fakeProvider({})
    const result = await inSandbox(envOutOfArgv(provider), (box) =>
      box.exec("cat; exit 3", { stdin: "piped" })
    )
    assert.equal(result.stdout, "piped")
    assert.equal(result.exitCode, 3)
  })
})

/** Run `use` on a sandbox from the real bwrap(), wrapped, made on a host
 *  whose umask is 002, which would leave the home group-writable. */
const inBwrap = async <T,>(
  env: Record<string, string>,
  use: (box: Awaited<ReturnType<typeof createSandbox>>) => Promise<T>
) => {
  const umask = process.umask(0o002)
  try {
    return await inSandbox(envOutOfArgv(bwrap({ env })), use)
  } finally {
    process.umask(umask)
  }
}

describe(
  "envOutOfArgv around the real bwrap()",
  {
    skip: withoutBwrap(),
  },
  () => {
    it("makes the sandbox's home private (0700)", async () => {
      const result = await inBwrap({}, (box) => box.exec(`stat -c %a "$HOME"`))
      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stdout, "700\n")
    })

    it("keeps a folder a command makes under the home private", async () => {
      const result = await inBwrap({}, (box) =>
        box.exec(
          `mkdir -p "$HOME/.cache/x" && stat -c %a "$HOME/.cache" "$HOME/.cache/x"`
        )
      )
      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stdout, "700\n700\n")
    })

    const privateHome = checkPlan(
      { checks: [], probes: [] },
      { quick: true }
    ).find((s) => s.name === "the home directory is private")
    if (privateHome?.kind !== "command") {
      throw new Error("no private-home step")
    }

    it("passes factory check's private-home step in a new sandbox", async () => {
      const result = await inBwrap({}, (box) => box.exec(privateHome.command))
      assert.equal(result.exitCode, 0, result.stdout + result.stderr)
    })

    it("fails factory check's private-home step, naming a home or a folder the group or others can write", async () => {
      const results = await inBwrap({}, async (box) => [
        await box.exec(`chmod 770 "$HOME"\n${privateHome.command}`),
        await box.exec(`chmod 707 "$HOME"\n${privateHome.command}`),
        await box.exec(
          `chmod 700 "$HOME" && mkdir -m 775 "$HOME/shared"\n${privateHome.command}`
        ),
      ])
      assert.deepEqual(
        results.map((r) => [r.exitCode, r.stdout]),
        [
          [
            1,
            "/home/agent can be written by the group or others. Make it private with chmod go-w.\n",
          ],
          [
            1,
            "/home/agent can be written by the group or others. Make it private with chmod go-w.\n",
          ],
          [
            1,
            "/home/agent/shared can be written by the group or others. Make it private with chmod go-w.\n",
          ],
        ]
      )
    })

    it("keeps a canary out of every process's cmdline while the sandbox runs", async () => {
      const canary = `canary-${Math.random().toString(36).slice(2)}`
      const cmdlinesWith = (needle: string) =>
        readdirSync("/proc")
          .filter((entry) => /^\d+$/.test(entry))
          .flatMap((pid) => {
            try {
              const cmdline = readFileSync(`/proc/${pid}/cmdline`, "utf8")
              return cmdline.includes(needle)
                ? [cmdline.replaceAll("\0", " ")]
                : []
            } catch {
              return [] // the process ended while we looked
            }
          })

      const marker = `marker-${Math.random().toString(36).slice(2)}`
      const result = await inSandbox(
        envOutOfArgv(bwrap({ env: { CANARY_TOKEN: canary } })),
        async (box) => {
          // The sleep is tagged with a marker, so the test knows the sandbox
          // is up and every process in it has started before it looks.
          const running = box.exec(
            `printf '%s' "$CANARY_TOKEN"; sh -c 'sleep 3' ${marker}`
          )
          const deadline = Date.now() + 10_000
          while (cmdlinesWith(marker).length === 0 && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 50))
          }
          assert.notDeepEqual(
            cmdlinesWith(marker),
            [],
            "the sandbox never started"
          )
          assert.deepEqual(cmdlinesWith(canary), [])
          return running
        }
      )
      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stdout, canary)
    })
  }
)
