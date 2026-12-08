import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import {
  checkPlan,
  capParallel,
  checksPrompt,
  defineFactory,
  limitText,
  logFile,
  npm,
  pnpm,
  resolveFactory,
  uv,
} from "./factory.mts"
import { fakeHost } from "./fake-host.mts"

const host = fakeHost({ repoRoot: "/work/goods" })

const pnpmHost = fakeHost({
  outputs: { "pnpm store path": "/home/dev/.local/share/pnpm/store/v10" },
  files: ["/home/dev/.cache/node/corepack"],
})

describe("resolveFactory", () => {
  it("gives an empty config today's names", () => {
    const { names } = resolveFactory(defineFactory({}), host)
    assert.deepEqual(names, {
      baseBranch: "main",
      baseRef: "origin/main",
      readyLabel: "ready-for-agent",
      humanLabel: "ready-for-human",
      needsInfoLabel: "needs-info",
      prLabel: "factory",
      inProgressLabel: "factory:in-progress",
      branchPrefix: "factory/issue-",
      plannerBranch: "factory/planner",
      preflightBranch: "factory/preflight",
      baseCheckBranch: "factory/base-check",
      environmentCheckBranch: "factory/environment-check",
    })
  })

  it("gives an empty config today's limits", () => {
    assert.deepEqual(resolveFactory({}, host).limits, {
      parallel: 3,
      maxWaves: 10,
      implementIterations: 10,
      ciFixIterations: 5,
      maxCiFixes: 2,
      maxCheckFixes: 2,
      addressIterations: 5,
      largeDiffLines: 700,
      maxTurns: {},
      maxBudgetUsd: {},
    })
  })

  it("caps a role's sessions where the config says, and no other role's", () => {
    const { limits } = resolveFactory(
      {
        limits: {
          maxTurns: { implementer: 200 },
          maxBudgetUsd: { reviewer: 2.5 },
        },
      },
      host
    )
    assert.deepEqual(limits.maxTurns, { implementer: 200 })
    assert.deepEqual(limits.maxBudgetUsd, { reviewer: 2.5 })
  })

  it("refuses a turn cap that isn't a positive whole number, naming the setting", () => {
    for (const turns of [0, -3, 2.5, Number.NaN]) {
      assert.throws(
        () =>
          resolveFactory(
            { limits: { maxTurns: { implementer: turns } } },
            host
          ),
        {
          message: `limits.maxTurns.implementer must be a positive whole number, got ${turns}.`,
        }
      )
    }
  })

  it("refuses a spend cap that isn't a positive number, naming the setting", () => {
    for (const usd of [0, -1, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () =>
          resolveFactory({ limits: { maxBudgetUsd: { prWriter: usd } } }, host),
        {
          message: `limits.maxBudgetUsd.prWriter must be a positive number, got ${usd}.`,
        }
      )
    }
  })

  it("stops starting work at the limit usage the config sets", () => {
    for (const usage of [0, 0.9, 1]) {
      assert.equal(
        resolveFactory({ limits: { stopAtLimitUsage: usage } }, host).limits
          .stopAtLimitUsage,
        usage
      )
    }
  })

  it("refuses a limit usage outside 0 to 1, naming the setting", () => {
    for (const usage of [-0.1, 1.5, 90, Number.NaN]) {
      assert.throws(
        () => resolveFactory({ limits: { stopAtLimitUsage: usage } }, host),
        {
          message: `limits.stopAtLimitUsage is a fraction of the subscription's limit, from 0 to 1, such as 0.9, got ${usage}.`,
        }
      )
    }
  })

  it("leaves auto-merge off unless the config sets a merge method", () => {
    assert.equal(resolveFactory({}, host).autoMerge, undefined)
    for (const method of ["squash", "merge", "rebase"] as const) {
      assert.equal(
        resolveFactory({ autoMerge: method }, host).autoMerge,
        method
      )
    }
  })

  it("refuses an auto-merge method GitHub doesn't have, naming the setting", () => {
    const config = JSON.parse('{"autoMerge": "fast-forward"}') as Parameters<
      typeof resolveFactory
    >[0]
    assert.throws(() => resolveFactory(config, host), {
      message:
        'autoMerge is how GitHub merges a pull request that passes every gate: "squash", "merge" or "rebase", got "fast-forward". Leave it out to merge by hand.',
    })
  })

  it("refuses a cap for a role the factory doesn't have", () => {
    assert.throws(
      () =>
        resolveFactory(
          { limits: { maxTurns: { coder: 10 } as Record<string, number> } },
          host
        ),
      {
        message:
          'limits.maxTurns: the factory has no "coder" role. Its roles: planner, implementer, reviewer, reviewAddresser, branchUpdater, prWriter, preflight.',
      }
    )
  })

  it("refuses a cap that isn't set per role", () => {
    assert.throws(
      () =>
        resolveFactory(
          { limits: { maxTurns: 50 as unknown as Record<string, number> } },
          host
        ),
      {
        message:
          "limits.maxTurns sets a cap per role, such as { implementer: 100 }, got 50.",
      }
    )
  })

  it("gives an empty config today's timeouts", () => {
    assert.deepEqual(resolveFactory({}, host).timeouts, {
      ticketMs: 10_800_000,
      updateMs: 3_600_000,
      addressMs: 7_200_000,
      ciMs: 2_700_000,
      ciPollMs: 60_000,
      mergeabilityRecheckMs: 15_000,
    })
  })

  it("gives an empty config today's retries", () => {
    assert.deepEqual(resolveFactory({}, host).retries, {
      agentAttempts: 3,
      delayMs: 60_000,
    })
  })

  it("gives an empty config today's model and effort for each role", () => {
    const { models } = resolveFactory({}, host)
    assert.deepEqual(models, {
      subagent: "claude-sonnet-5-5",
      planner: { model: "claude-sonnet-5-5", effort: "high" },
      implementer: { model: "claude-opus-5-5", effort: "medium" },
      reviewer: { model: "claude-opus-5-5", effort: "high" },
      reviewAddresser: { model: "claude-opus-5-5", effort: "high" },
      branchUpdater: { model: "claude-opus-5-5", effort: "high" },
      prWriter: { model: "claude-sonnet-5-5", effort: "medium" },
      preflight: { model: "claude-haiku-5-5", effort: "low" },
    })
  })

  it("writes the run logs under the repo's .factory/logs", () => {
    assert.equal(resolveFactory({}, host).logDir, "/work/goods/.factory/logs")
  })

  it("uses a limit the config sets and keeps the defaults beside it", () => {
    const { limits } = resolveFactory({ limits: { parallel: 1 } }, host)
    assert.equal(limits.parallel, 1)
    assert.equal(limits.maxWaves, 10)
  })

  it("derives the base ref from an overridden base branch", () => {
    const { names } = resolveFactory({ names: { baseBranch: "trunk" } }, host)
    assert.equal(names.baseRef, "origin/trunk")
  })

  it("uses a label the config sets and keeps the other labels", () => {
    const { names } = resolveFactory({ names: { prLabel: "bot" } }, host)
    assert.equal(names.prLabel, "bot")
    assert.equal(names.readyLabel, "ready-for-agent")
  })

  it("sends a ticket back under the needs-info label the config sets", () => {
    const { names } = resolveFactory(
      { names: { needsInfoLabel: "question" } },
      host
    )
    assert.equal(names.needsInfoLabel, "question")
  })

  it("overrides one role's effort and keeps its model", () => {
    const { models } = resolveFactory(
      { models: { reviewer: { effort: "max" } } },
      host
    )
    assert.deepEqual(models.reviewer, {
      model: "claude-opus-5-5",
      effort: "max",
    })
    assert.equal(models.planner.effort, "high")
  })

  it("uses the subagent model the config sets and keeps the roles'", () => {
    const { models } = resolveFactory(
      { models: { subagent: "claude-haiku-5-5" } },
      host
    )
    assert.equal(models.subagent, "claude-haiku-5-5")
    assert.deepEqual(models.reviewer, {
      model: "claude-opus-5-5",
      effort: "high",
    })
  })

  it("uses a timeout the config sets and keeps the others", () => {
    const { timeouts } = resolveFactory({ timeouts: { ciMs: 60_000 } }, host)
    assert.equal(timeouts.ciMs, 60_000)
    assert.equal(timeouts.ticketMs, 10_800_000)
  })

  it("uses retries the config sets and keeps the others", () => {
    const { retries } = resolveFactory({ retries: { agentAttempts: 1 } }, host)
    assert.deepEqual(retries, { agentAttempts: 1, delayMs: 60_000 })
  })

  it("refuses a limit that isn't a positive whole number", () => {
    for (const parallel of [0, -1, 1.5]) {
      assert.throws(
        () => resolveFactory({ limits: { parallel } }, host),
        /limits\.parallel must be a positive whole number/
      )
    }
  })

  it("refuses a timeout that isn't positive", () => {
    assert.throws(
      () => resolveFactory({ timeouts: { ticketMs: 0 } }, host),
      /timeouts\.ticketMs must be a positive number/
    )
  })
})

describe("the version range", () => {
  it("runs a CLI inside the config's range", () => {
    const cli = fakeHost({ factoryVersion: "0.3.2" })
    assert.doesNotThrow(() => resolveFactory({ version: "^0.3.0" }, cli))
  })

  it("stops a CLI outside the range, naming the range and the install", () => {
    const cli = fakeHost({ factoryVersion: "0.4.0" })
    assert.throws(
      () => resolveFactory({ version: "^0.3.0" }, cli),
      (error: Error) =>
        error.message.includes("^0.3.0") &&
        error.message.includes("0.4.0") &&
        error.message.includes('npm install -g "@tirso0882/factory@^0.3.0"')
    )
  })

  it("stops on the version before any other mistake in the config", () => {
    const cli = fakeHost({ factoryVersion: "0.4.0" })
    assert.throws(
      () => resolveFactory({ version: "^0.3.0", limits: { parallel: 0 } }, cli),
      /\^0\.3\.0/
    )
  })

  it("refuses a version that isn't a semver range", () => {
    assert.throws(
      () => resolveFactory({ version: "latest please" }, host),
      /version: "latest please" isn't a semver range/
    )
  })

  it("runs any CLI when the config sets no range", () => {
    const cli = fakeHost({ factoryVersion: "9.0.0" })
    assert.doesNotThrow(() => resolveFactory({}, cli))
  })
})

describe("logFile", () => {
  it("names the log after the branch and the agent", () => {
    assert.deepEqual(
      logFile("/work/goods/.factory/logs", "factory/issue-42", "reviewer #42"),
      {
        type: "file",
        path: "/work/goods/.factory/logs/factory-issue-42-reviewer--42.log",
      }
    )
  })
})

describe("limitText", () => {
  it("says whole hours in hours", () => {
    assert.equal(limitText(10_800_000), "3-hour")
  })

  it("says a limit that isn't whole hours in minutes", () => {
    assert.equal(limitText(5_400_000), "90-minute")
  })
})

describe("checks and probes", () => {
  it("refuses a check without a command", () => {
    assert.throws(
      () => resolveFactory({ probes: [{ name: "x", command: " " }] }, host),
      /probes\[0\] needs a name and a command/
    )
  })

  it("refuses a check without a name", () => {
    assert.throws(
      () => resolveFactory({ checks: [{ name: "", command: "true" }] }, host),
      /checks\[0\] needs a name and a command/
    )
  })
})

describe("checksPrompt", () => {
  it("lists the configured checks for the agents, slow ones included", () => {
    const factory = resolveFactory(
      {
        checks: [
          { name: "formatting", command: "pnpm format:check" },
          { name: "tests", command: "pnpm test", slow: true },
        ],
      },
      host
    )
    assert.equal(
      checksPrompt(factory),
      "```bash\npnpm format:check  # formatting\npnpm test  # tests\n```"
    )
  })
})

describe("checkPlan", () => {
  const factory = resolveFactory(
    {
      probes: [
        { name: "deps installed", command: "test -d node_modules" },
        { name: "slow probe", command: "sleep 60", slow: true },
      ],
      checks: [
        { name: "lint", command: "pnpm lint" },
        { name: "tests", command: "pnpm test", slow: true },
      ],
    },
    host
  )
  const names = (quick: boolean) =>
    checkPlan(factory, { quick }).map((step) => step.name)

  it("runs the probes, then the checks, then the security checks", () => {
    assert.deepEqual(names(false), [
      "deps installed",
      "slow probe",
      "lint",
      "tests",
      "the home directory is private",
      "the repo's .env is not in the worktree",
      "no host secret or canary reaches the sandbox",
    ])
  })

  it("keeps the security checks when the config lists nothing", () => {
    for (const config of [{}, { checks: [], probes: [] }]) {
      const plan = checkPlan(resolveFactory(config, host), { quick: true })
      assert.deepEqual(
        plan.map((step) => step.name),
        [
          "the home directory is private",
          "the repo's .env is not in the worktree",
          "no host secret or canary reaches the sandbox",
        ]
      )
    }
  })

  it("skips what's marked slow with --quick", () => {
    assert.deepEqual(names(true), [
      "deps installed",
      "lint",
      "the home directory is private",
      "the repo's .env is not in the worktree",
      "no host secret or canary reaches the sandbox",
    ])
  })
})

describe("factory check's private-home step", () => {
  const step = checkPlan(resolveFactory({}, host), { quick: true }).find(
    (s) => s.name === "the home directory is private"
  )
  if (step?.kind !== "command") throw new Error("no private-home step")

  /** Run the step with `$HOME` at a fresh private folder `arrange` fills, or
   *  at a link to it if `linked`. The home sits in a folder of its own, so
   *  `arrange` can put things beside it too, at `join(home, "..")`. */
  const run = (arrange: (home: string) => void, { linked = false } = {}) => {
    const dir = mkdtempSync(join(tmpdir(), "private-home-"))
    const home = join(dir, linked ? "link" : "home")
    try {
      mkdirSync(join(dir, "home"))
      chmodSync(join(dir, "home"), 0o700)
      if (linked) symlinkSync(join(dir, "home"), home)
      arrange(home)
      const result = spawnSync("sh", ["-c", step.command], {
        env: { HOME: home, PATH: process.env["PATH"] },
        encoding: "utf8",
      })
      return {
        home,
        exitCode: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
        output: `${result.stdout}${result.stderr}`,
      }
    } finally {
      // So a folder a test locked can be removed.
      spawnSync("chmod", ["-R", "u+rwx", dir])
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it("passes a private home", () => {
    const result = run((home) =>
      mkdirSync(join(home, ".cache"), { mode: 0o700 })
    )
    assert.equal(result.exitCode, 0, result.output)
    assert.equal(result.output, "")
  })

  it("fails a home that holds the host's ~/.ssh", () => {
    const result = run((home) => mkdirSync(join(home, ".ssh")))
    assert.equal(result.exitCode, 1)
  })

  it("fails a home the group can write, naming it", () => {
    const result = run((home) => chmodSync(home, 0o770))
    assert.equal(result.exitCode, 1)
    assert.equal(
      result.output,
      `${result.home} can be written by the group or others. Make it private with chmod go-w.\n`
    )
  })

  it("fails a folder under the home that others can write, naming only it", () => {
    const result = run((home) => {
      mkdirSync(join(home, ".cache/x"), { recursive: true, mode: 0o700 })
      mkdirSync(join(home, ".cache/y"), { mode: 0o700 })
      chmodSync(join(home, ".cache/x"), 0o707)
    })
    assert.equal(result.exitCode, 1)
    assert.equal(
      result.output,
      `${result.home}/.cache/x can be written by the group or others. Make it private with chmod go-w.\n`
    )
  })

  it("looks in a home that is a link to a folder", () => {
    const result = run(
      (home) => {
        mkdirSync(join(home, "shared"))
        chmodSync(join(home, "shared"), 0o770)
      },
      { linked: true }
    )
    assert.equal(result.exitCode, 1)
    assert.equal(
      result.output,
      `${result.home}/shared can be written by the group or others. Make it private with chmod go-w.\n`
    )
  })

  it("still names a folder others can write beside one it can't look in", () => {
    const result = run((home) => {
      mkdirSync(join(home, "locked"))
      chmodSync(join(home, "locked"), 0o000)
      mkdirSync(join(home, "shared"))
      chmodSync(join(home, "shared"), 0o777)
    })
    assert.equal(result.exitCode, 1)
    assert.equal(
      result.stdout,
      `${result.home}/shared can be written by the group or others. Make it private with chmod go-w.\n`
    )
  })

  it(
    "fails a home with a folder it can't look in, naming it",
    { skip: process.getuid?.() === 0 && "root can look in any folder" },
    () => {
      const result = run((home) => {
        mkdirSync(join(home, "locked"))
        chmodSync(join(home, "locked"), 0o000)
      })
      assert.equal(result.exitCode, 1)
      assert.match(result.stderr, /\/home\/locked'?: Permission denied/)
    }
  )

  it("names a folder with a space or a line break in its name whole", () => {
    const result = run((home) => {
      mkdirSync(join(home, "a b\nc"))
      chmodSync(join(home, "a b\nc"), 0o770)
    })
    assert.equal(result.exitCode, 1)
    assert.equal(
      result.output,
      `${result.home}/a b\nc can be written by the group or others. Make it private with chmod go-w.\n`
    )
  })

  it("doesn't count a file others can write, only folders", () => {
    const result = run((home) => {
      writeFileSync(join(home, "notes"), "")
      chmodSync(join(home, "notes"), 0o666)
    })
    assert.equal(result.exitCode, 0, result.output)
  })

  it("doesn't count a folder the group and others can read and enter but not write", () => {
    const result = run((home) => {
      mkdirSync(join(home, ".cache"))
      chmodSync(join(home, ".cache"), 0o755)
    })
    assert.equal(result.exitCode, 0, result.output)
  })

  it("doesn't follow a link out of the home, as the skill links are, to a folder others can write", () => {
    const result = run((home) => {
      const outside = join(home, "../skills")
      mkdirSync(outside)
      chmodSync(outside, 0o777)
      symlinkSync(outside, join(home, "skills"))
    })
    assert.equal(result.exitCode, 0, result.output)
  })
})

describe("the pnpm() toolchain", () => {
  const { sandbox, probes } = resolveFactory({ toolchains: [pnpm()] }, pnpmHost)

  it("mounts the store writable and corepack's cache read-only", () => {
    assert.deepEqual(sandbox.mounts, [
      {
        hostPath: "/home/dev/.local/share/pnpm/store",
        sandboxPath: "/home/dev/.local/share/pnpm/store",
      },
      {
        hostPath: "/home/dev/.cache/node/corepack",
        sandboxPath: "/home/dev/.cache/node/corepack",
        readonly: true,
      },
    ])
  })

  it("points pnpm and corepack at the mounts", () => {
    assert.deepEqual(sandbox.env(1), {
      npm_config_store_dir: "/home/dev/.local/share/pnpm/store",
      COREPACK_HOME: "/home/dev/.cache/node/corepack",
    })
  })

  it("installs from the lockfile", () => {
    assert.deepEqual(sandbox.setup, [
      {
        command: "pnpm install --frozen-lockfile --prefer-offline",
        timeoutSeconds: 600,
      },
    ])
  })

  it("probes that pnpm runs and uses the mounted store", () => {
    assert.deepEqual(
      probes.map((p) => p.command),
      [
        "pnpm --version",
        'test "$(dirname "$(pnpm store path)")" = "$npm_config_store_dir"',
      ]
    )
  })

  it("uses COREPACK_HOME when the host sets it", () => {
    const { sandbox } = resolveFactory(
      { toolchains: [pnpm()] },
      fakeHost({
        outputs: { "pnpm store path": "/store/v10" },
        files: ["/opt/corepack"],
        env: { COREPACK_HOME: "/opt/corepack" },
      })
    )
    assert.equal(sandbox.env(0)["COREPACK_HOME"], "/opt/corepack")
  })

  it("leaves corepack out when the host has no corepack cache", () => {
    const { sandbox } = resolveFactory(
      { toolchains: [pnpm()] },
      fakeHost({ outputs: { "pnpm store path": "/store/v10" } })
    )
    assert.deepEqual(sandbox.mounts, [
      { hostPath: "/store", sandboxPath: "/store" },
    ])
    assert.deepEqual(sandbox.env(0), { npm_config_store_dir: "/store" })
  })
})

describe("the npm() toolchain", () => {
  const { sandbox, probes } = resolveFactory(
    { toolchains: [npm()] },
    fakeHost({ outputs: { "npm config get cache": "/home/dev/.npm" } })
  )

  it("mounts npm's cache writable", () => {
    assert.deepEqual(sandbox.mounts, [
      { hostPath: "/home/dev/.npm", sandboxPath: "/home/dev/.npm" },
    ])
  })

  it("points npm at the mounted cache", () => {
    assert.deepEqual(sandbox.env(1), { npm_config_cache: "/home/dev/.npm" })
  })

  it("installs from the lockfile without running install scripts", () => {
    assert.deepEqual(sandbox.setup, [
      {
        command: "npm ci --ignore-scripts --prefer-offline",
        timeoutSeconds: 600,
      },
    ])
  })

  it("probes that npm uses the mounted cache", () => {
    assert.deepEqual(
      probes.map((p) => p.command),
      ['test "$(npm config get cache)" = "$npm_config_cache"']
    )
  })
})

describe("the uv() toolchain", () => {
  const { sandbox, probes } = resolveFactory(
    { toolchains: [uv()] },
    fakeHost({
      outputs: {
        "uv cache dir": "/home/dev/.cache/uv",
        "uv python dir": "/home/dev/.local/share/uv/python",
      },
    })
  )

  it("mounts uv's cache and its Pythons writable", () => {
    assert.deepEqual(sandbox.mounts, [
      { hostPath: "/home/dev/.cache/uv", sandboxPath: "/home/dev/.cache/uv" },
      {
        hostPath: "/home/dev/.local/share/uv/python",
        sandboxPath: "/home/dev/.local/share/uv/python",
      },
    ])
  })

  it("points uv at the mounts", () => {
    assert.deepEqual(sandbox.env(1), {
      UV_CACHE_DIR: "/home/dev/.cache/uv",
      UV_PYTHON_INSTALL_DIR: "/home/dev/.local/share/uv/python",
    })
  })

  it("syncs from the lockfile", () => {
    assert.deepEqual(sandbox.setup, [
      { command: "uv sync --locked", timeoutSeconds: 600 },
    ])
  })

  it("probes that uv uses the mounted cache", () => {
    assert.deepEqual(
      probes.map((p) => p.command),
      ['test "$(uv cache dir)" = "$UV_CACHE_DIR"']
    )
  })
})

describe("the sandbox a config declares", () => {
  const bothHost = fakeHost({
    outputs: {
      "pnpm store path": "/store/v10",
      "uv cache dir": "/uv-cache",
      "uv python dir": "/uv-python",
    },
  })
  const factory = resolveFactory(
    {
      toolchains: [pnpm(), uv()],
      mounts: [
        { hostPath: "/data/fixtures", readonly: true },
        { hostPath: "/opt/tool", sandboxPath: "/tool" },
      ],
      env: (slot) => ({ REDIS_URL: `redis://localhost:6379/${slot}` }),
      setup: [{ command: 'chmod 700 "$HOME"' }],
      probes: [{ name: "deps", command: "test -d node_modules" }],
      maxSlots: 15,
    },
    bothHost
  )

  it("runs the toolchains' setup first, in order, then the project's", () => {
    assert.deepEqual(
      factory.sandbox.setup.map((step) => step.command),
      [
        "pnpm install --frozen-lockfile --prefer-offline",
        "uv sync --locked",
        'chmod 700 "$HOME"',
      ]
    )
  })

  it("mounts the toolchains' paths, then the project's", () => {
    assert.deepEqual(factory.sandbox.mounts, [
      { hostPath: "/store", sandboxPath: "/store" },
      { hostPath: "/uv-cache", sandboxPath: "/uv-cache" },
      { hostPath: "/uv-python", sandboxPath: "/uv-python" },
      {
        hostPath: "/data/fixtures",
        sandboxPath: "/data/fixtures",
        readonly: true,
      },
      { hostPath: "/opt/tool", sandboxPath: "/tool" },
    ])
  })

  it("lists the toolchains' probes before the project's", () => {
    assert.deepEqual(
      factory.probes.map((p) => p.name),
      [
        "pnpm runs from the mounted corepack cache",
        "pnpm uses the mounted store",
        "uv uses the mounted cache",
        "deps",
      ]
    )
  })

  it("gives each slot the project's variables for it beside the caches'", () => {
    assert.deepEqual(factory.sandbox.env(3), {
      npm_config_store_dir: "/store",
      UV_CACHE_DIR: "/uv-cache",
      UV_PYTHON_INSTALL_DIR: "/uv-python",
      REDIS_URL: "redis://localhost:6379/3",
    })
    assert.equal(
      factory.sandbox.env(0)["REDIS_URL"],
      "redis://localhost:6379/0"
    )
  })

  it("refuses a slot past maxSlots, or one that isn't a slot", () => {
    for (const slot of [16, -1, 1.5]) {
      assert.throws(
        () => factory.sandbox.env(slot),
        /Sandbox slot must be 0 to 15/
      )
    }
  })

  it("gives a config with no sandbox declarations an empty sandbox", () => {
    const { sandbox } = resolveFactory({}, host)
    assert.deepEqual(sandbox.mounts, [])
    assert.deepEqual(sandbox.setup, [])
    assert.deepEqual(sandbox.env(7), {})
  })
})

describe("the slot cap", () => {
  it("caps the configured parallel limit at maxSlots", () => {
    const factory = resolveFactory(
      { limits: { parallel: 20 }, maxSlots: 15 },
      host
    )
    assert.equal(factory.limits.parallel, 15)
    assert.equal(factory.maxSlots, 15)
  })

  it("keeps a parallel limit under maxSlots", () => {
    const factory = resolveFactory(
      { limits: { parallel: 3 }, maxSlots: 15 },
      host
    )
    assert.equal(factory.limits.parallel, 3)
  })

  it("caps a parallel count asked for on the command line", () => {
    const factory = resolveFactory({ maxSlots: 15 }, host)
    assert.equal(capParallel(factory, 40), 15)
    assert.equal(capParallel(factory, 2), 2)
  })

  it("has no cap when the project sets no maxSlots", () => {
    const factory = resolveFactory({ limits: { parallel: 40 } }, host)
    assert.equal(factory.limits.parallel, 40)
    assert.equal(factory.maxSlots, undefined)
    assert.equal(capParallel(factory, 100), 100)
    assert.deepEqual(factory.sandbox.env(100), {})
  })

  it("refuses a maxSlots that isn't a positive whole number", () => {
    assert.throws(
      () => resolveFactory({ maxSlots: 0 }, host),
      /maxSlots must be a positive whole number/
    )
  })
})

describe("services", () => {
  it("resolves the compose file inside .factory", () => {
    const { services } = resolveFactory({ services: "compose.yaml" }, host)
    assert.deepEqual(services, {
      composeFile: "/work/goods/.factory/compose.yaml",
    })
  })

  it("has none when the project declares none", () => {
    assert.equal(resolveFactory({}, host).services, undefined)
  })
})

describe("the private home", () => {
  it("refuses a mount of the real home or a directory above it", () => {
    for (const hostPath of ["/home/dev", "/home/dev/", "/home", "/"]) {
      assert.throws(
        () => resolveFactory({ mounts: [{ hostPath }] }, host),
        /would show the sandbox your home directory/
      )
    }
  })

  it("refuses a mount of the home's credentials", () => {
    for (const hostPath of [
      "/home/dev/.ssh",
      "/home/dev/.config/gh",
      "/home/dev/.claude",
      "/home/dev/.config",
    ]) {
      assert.throws(
        () => resolveFactory({ mounts: [{ hostPath }] }, host),
        /would show the sandbox your credentials/
      )
    }
  })

  it("allows a mount inside the home", () => {
    const { sandbox } = resolveFactory(
      { mounts: [{ hostPath: "/home/dev/.cache/tool" }] },
      host
    )
    assert.equal(sandbox.mounts[0]?.hostPath, "/home/dev/.cache/tool")
  })

  it("refuses a variable that would move the sandbox's home", () => {
    const factory = resolveFactory({ env: () => ({ HOME: "/home/dev" }) }, host)
    assert.throws(() => factory.sandbox.env(1), /env can't set HOME/)
  })

  it("refuses a variable that would repoint a toolchain's cache", () => {
    const factory = resolveFactory(
      {
        toolchains: [pnpm()],
        env: () => ({ npm_config_store_dir: "/elsewhere" }),
      },
      pnpmHost
    )
    assert.throws(
      () => factory.sandbox.env(1),
      /env can't set npm_config_store_dir: the pnpm toolchain sets it/
    )
  })
})

describe("skills", () => {
  const skillHost = fakeHost({
    files: ["/home/dev/.claude/skills/pr/SKILL.md"],
    links: { "/home/dev/.claude/skills/pr": "/home/dev/.agents/skills/pr" },
  })

  it("mounts each listed skill's real directory read-only", () => {
    const { sandbox } = resolveFactory({ skills: ["pr"] }, skillHost)
    assert.deepEqual(sandbox.mounts, [
      {
        hostPath: "/home/dev/.agents/skills/pr",
        sandboxPath: "/home/dev/.agents/skills/pr",
        readonly: true,
      },
    ])
  })

  it("links each listed skill into the sandbox's home", () => {
    const { sandbox } = resolveFactory({ skills: ["pr"] }, skillHost)
    assert.deepEqual(sandbox.setup, [
      {
        command: `mkdir -p "$HOME/.claude/skills" && ln -sfn '/home/dev/.agents/skills/pr' "$HOME/.claude/skills/pr"`,
      },
    ])
  })

  it("probes that each listed skill is linked", () => {
    const { probes } = resolveFactory({ skills: ["pr"] }, skillHost)
    assert.deepEqual(probes, [
      {
        name: "the pr skill is linked into the sandbox's home",
        command: 'test -f "$HOME/.claude/skills/pr/SKILL.md"',
      },
    ])
  })

  it("mounts and links a skill listed twice once", () => {
    const { sandbox } = resolveFactory({ skills: ["pr", "pr"] }, skillHost)
    assert.equal(sandbox.mounts.length, 1)
    assert.equal(sandbox.setup.length, 1)
  })

  it("mounts a skill that lives in ~/.claude/skills itself", () => {
    const { sandbox } = resolveFactory(
      { skills: ["pr"] },
      fakeHost({ files: ["/home/dev/.claude/skills/pr/SKILL.md"] })
    )
    assert.equal(sandbox.mounts[0]?.hostPath, "/home/dev/.claude/skills/pr")
  })

  it("refuses a skill whose link would show the home or credentials", () => {
    for (const target of ["/home/dev", "/home/dev/.claude", "/home/dev/.ssh"]) {
      const linkedHost = fakeHost({
        files: ["/home/dev/.claude/skills/pr/SKILL.md"],
        links: { "/home/dev/.claude/skills/pr": target },
      })
      assert.throws(
        () => resolveFactory({ skills: ["pr"] }, linkedHost),
        /would show the sandbox your home or credentials/,
        target
      )
    }
  })

  it("refuses a listed skill the host doesn't have, naming it and its path", () => {
    assert.throws(
      () => resolveFactory({ skills: ["pr", "tdd"] }, skillHost),
      /the tdd skill is missing: no \/home\/dev\/\.claude\/skills\/tdd\/SKILL\.md/
    )
  })

  it("refuses a skill name that would leave the skills directory", () => {
    for (const name of ["../.ssh", "a/b", "..", ""]) {
      assert.throws(
        () => resolveFactory({ skills: [name] }, skillHost),
        /isn't a skill's directory name/
      )
    }
  })

  it("needs no skill when the config lists none", () => {
    const { sandbox, probes } = resolveFactory({}, fakeHost())
    assert.deepEqual(
      { mounts: sandbox.mounts, setup: sandbox.setup, probes },
      { mounts: [], setup: [], probes: [] }
    )
  })
})

describe("the pull request template", () => {
  const prHost = fakeHost({ files: ["/home/dev/.claude/skills/pr/SKILL.md"] })

  it("sends the reviewer to the pr skill for the pull request when it's listed", () => {
    const { PULL_REQUEST_GUIDE: pullRequestGuide } = resolveFactory(
      { skills: ["pr"] },
      prHost
    ).prompts.publish
    assert.match(pullRequestGuide, /Use the `pr` skill/)
    assert.doesNotMatch(pullRequestGuide, /## Summary/)
  })

  it("gives the reviewer the built-in template for the pull request when pr isn't listed", () => {
    const { PULL_REQUEST_GUIDE: pullRequestGuide } = resolveFactory(
      {},
      fakeHost()
    ).prompts.publish
    assert.doesNotMatch(pullRequestGuide, /`pr` skill/)
    for (const section of ["## Summary", "## Evidence", "## Merge Danger"]) {
      assert.ok(pullRequestGuide.includes(section), section)
    }
  })
})

describe("the prompts' project text", () => {
  it("gives the reviewer the project's standards file from .factory", () => {
    const { prompts } = resolveFactory(
      { standards: "CODING_STANDARDS.md" },
      fakeHost({
        contents: {
          "/repo/.factory/CODING_STANDARDS.md": "# Standards\n\nNo `any`.",
        },
      })
    )
    assert.equal(prompts.review.CODING_STANDARDS, "# Standards\n\nNo `any`.")
  })

  it("gives every agent that writes code the standards the reviewer holds it to", () => {
    const { prompts } = resolveFactory(
      { standards: "CODING_STANDARDS.md" },
      fakeHost({
        contents: {
          "/repo/.factory/CODING_STANDARDS.md": "# Standards\n\nNo `any`.",
        },
      })
    )
    assert.equal(prompts.implement.CODING_STANDARDS, "# Standards\n\nNo `any`.")
    assert.equal(
      prompts.addressReview.CODING_STANDARDS,
      "# Standards\n\nNo `any`."
    )
  })

  it("tells the reviewer to follow the code around it when no standards are set", () => {
    const { prompts } = resolveFactory({}, host)
    assert.match(prompts.review.CODING_STANDARDS, /no coding standards file/)
  })

  it("refuses a standards file that isn't there", () => {
    assert.throws(
      () => resolveFactory({ standards: "STANDARDS.md" }, host),
      /standards: can't read \/work\/goods\/.factory\/STANDARDS.md/
    )
  })
  it("appends a workflow's instructions to that workflow's prompt only", () => {
    const { prompts } = resolveFactory(
      { instructions: { implement: "Run `make e2e` for changes under web/." } },
      host
    )
    assert.match(
      prompts.implement.INSTRUCTIONS,
      /Run `make e2e` for changes under web\/\./
    )
    for (const workflow of [
      "plan",
      "review",
      "addressReview",
      "updateBranch",
      "publish",
    ] as const) {
      assert.equal(prompts[workflow].INSTRUCTIONS, "")
    }
  })

  it("refuses instructions for a workflow the factory doesn't have", () => {
    assert.throws(
      () =>
        resolveFactory(
          defineFactory({
            // @ts-expect-error: no such workflow
            instructions: { implementer: "Be careful." },
          }),
          host
        ),
      /instructions: the factory has no "implementer" workflow/
    )
  })
  describe("lockfiles", () => {
    const { prompts, lockfiles } = resolveFactory(
      { toolchains: [npm(), pnpm(), uv()] },
      fakeHost({
        outputs: {
          "npm config get cache": "/home/dev/.npm",
          "pnpm store path": "/home/dev/.local/share/pnpm/store/v10",
          "uv cache dir": "/home/dev/.cache/uv",
          "uv python dir": "/home/dev/.local/share/uv/python",
        },
      })
    )

    it("lists the toolchains' lockfiles from the repo's root", () => {
      assert.deepEqual(lockfiles, [
        "package-lock.json",
        "pnpm-lock.yaml",
        "uv.lock",
      ])
    })

    it("leaves the toolchains' lockfiles out of the reviewer's diff", () => {
      assert.equal(
        prompts.review.LOCKFILE_EXCLUDES,
        "':!package-lock.json' ':!pnpm-lock.yaml' ':!uv.lock'"
      )
    })

    it("tells the reviewer how to read the lockfiles it left out", () => {
      assert.match(
        prompts.review.LOCKFILES,
        /git diff origin\/main\.\.\.HEAD -- package-lock\.json pnpm-lock\.yaml uv\.lock/
      )
    })

    it("tells the branch updater how each toolchain regenerates its lockfile", () => {
      const text = prompts.updateBranch.LOCKFILES
      assert.match(text, /git checkout --theirs <lockfile>/)
      assert.match(
        text,
        /`package-lock\.json`.*`package\.json`.*`npm install --package-lock-only --ignore-scripts --prefer-offline`/
      )
      assert.match(
        text,
        /`pnpm-lock\.yaml`.*`package\.json`.*`pnpm install --prefer-offline`/
      )
      assert.match(text, /`uv\.lock`.*`pyproject\.toml`.*`uv lock`/)
    })

    it("tells the branch updater to install from a changed lockfile", () => {
      const text = prompts.updateBranch.LOCKFILES
      assert.match(text, /`npm ci --ignore-scripts --prefer-offline`/)
      assert.match(text, /`pnpm install --frozen-lockfile --prefer-offline`/)
      assert.match(text, /`uv sync --locked`/)
    })

    it("says nothing of lockfiles when no toolchain has one", () => {
      const bare = resolveFactory({}, host).prompts
      assert.equal(bare.review.LOCKFILE_EXCLUDES, "")
      assert.equal(bare.review.LOCKFILES, "")
      assert.equal(bare.updateBranch.LOCKFILES, "")
    })
  })
  it("lists the checks in every prompt whose agent runs them", () => {
    const { prompts } = resolveFactory(
      { checks: [{ name: "tests", command: "make test" }] },
      host
    )
    const listed = "```bash\nmake test  # tests\n```"
    assert.equal(prompts.implement.CHECKS, listed)
    assert.equal(prompts.review.CHECKS, listed)
    assert.equal(prompts.addressReview.CHECKS, listed)
    assert.equal(prompts.updateBranch.CHECKS, listed)
  })
})
