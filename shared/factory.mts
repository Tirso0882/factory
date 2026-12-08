// The factory's settings: a project's `.factory/factory.config.mts` declares
// what differs from the defaults, and `resolveFactory` turns that config plus
// facts about the host into what a run uses. Pure: no files, commands or
// environment here, so the tests fake the host as plain data
// (factory.test.mts).

import { dirname, join, relative, resolve } from "node:path"
import semver from "semver"
import { type AgentEnv, resolveAgentEnv } from "./agent-env.mts"
import { type SetupStep, shellQuote } from "./setup.mts"

export type Effort = "low" | "medium" | "high" | "xhigh" | "max"

export type ModelChoice = { model: string; effort: Effort }

/** Each role's model and effort, and the model every agent's subagents run
 *  on. Claude Code takes no effort for subagents. */
export type Models = Record<Role, ModelChoice> & { subagent: string }

const ROLES = [
  "planner",
  "implementer",
  "reviewer",
  "reviewAddresser",
  "branchUpdater",
  "prWriter",
  "preflight",
] as const

export const WORKFLOWS = [
  "plan",
  "implement",
  "review",
  "addressReview",
  "updateBranch",
  "publish",
] as const

/** A step of the run with its own prompt. */
export type Workflow = (typeof WORKFLOWS)[number]

const isWorkflow = (name: string): name is Workflow =>
  WORKFLOWS.some((workflow) => workflow === name)

/** An agent the factory runs, each with its own model and effort. */
export type Role = (typeof ROLES)[number]

export type Names = {
  baseBranch: string
  readyLabel: string
  humanLabel: string
  /** On a ticket the planner sent back, in place of the ready label. */
  needsInfoLabel: string
  prLabel: string
  /** On a ticket or pull request while a run works on it. */
  inProgressLabel: string
  /** A ticket's branch is this plus its issue number. */
  branchPrefix: string
  plannerBranch: string
  preflightBranch: string
  /** The host checks the base branch on it before the run's first ticket. */
  baseCheckBranch: string
  environmentCheckBranch: string
}

export type Limits = {
  /** Parallel agents share one Claude subscription's rate limits. Each
   *  ticket holds a slot from its sandbox to its last CI result. */
  parallel: number
  /** Rounds of update, address, plan and build in one run. */
  maxWaves: number
  /** Each implementer iteration is a fresh session that picks up from the
   *  branch's commits. Ten is plenty for a ticket sized for one agent. */
  implementIterations: number
  /** Iterations the implementer gets for each fix of a failed check, CI's
   *  or the host's. */
  ciFixIterations: number
  /** Fixes the implementer gets for failed CI, or for a check the branch
   *  weakens after a CI fix or a review addresser session, before CI that
   *  still fails sends the ticket to a person. A weakened check that
   *  survives goes in the pull request instead. */
  maxCiFixes: number
  /** Fixes the implementer gets each time the host runs the checks in the
   *  sandbox and scans the branch for a check it weakens, after the
   *  implementer and after the reviewer, before a check that still fails
   *  sends the ticket to a person. A weakened check that survives goes in the
   *  pull request instead. */
  maxCheckFixes: number
  /** Iterations the review addresser gets. */
  addressIterations: number
  /** Changed lines, lockfiles left out, past which a ticket's pull request
   *  opens by saying it's large and may be worth splitting. It never blocks
   *  the pull request. */
  largeDiffLines: number
  /** Turns one session of a role may take, by role, as Claude Code counts
   *  them. A session that stops at its cap hands its ticket or pull request
   *  to a person. Each cap is per session, not per ticket. No cap when
   *  unset. */
  maxTurns: Partial<Record<Role, number>>
  /** What one session of a role may spend, by role, in US dollars as Claude
   *  Code estimates it. Spend can pass the cap by one response. A session
   *  that stops at its cap hands its ticket or pull request to a person.
   *  Each cap is per session, not per ticket. No cap when unset. */
  maxBudgetUsd: Partial<Record<Role, number>>
  /** The fraction of the subscription's limit, from 0 to 1, past which the
   *  run starts no ticket or pull request, so those in flight have the rest
   *  to finish. It's read from the usage the sessions last saw, for whichever
   *  window (five hours or seven days) is nearest its limit. The run never
   *  stops for it when unset. */
  stopAtLimitUsage?: number
}

/** A per-session cap: a key of `Limits` set by role. */
export type SessionCap = "maxTurns" | "maxBudgetUsd"

export type Timeouts = {
  /** Wall clock for one ticket, CI waits included. When it runs out, the
   *  agent in flight is killed and the ticket goes to a person. */
  ticketMs: number
  /** Bringing one conflicting pull request up to date, the agent included. */
  updateMs: number
  /** Addressing your review of one pull request, its CI fixes included. */
  addressMs: number
  /** Waiting for CI on one commit. */
  ciMs: number
  /** Between two reads of CI's checks. */
  ciPollMs: number
  /** GitHub works out whether a pull request merges after the first read
   *  asks. */
  mergeabilityRecheckMs: number
}

export type Retries = { agentAttempts: number; delayMs: number }

/** A shell command that must exit 0 inside a sandbox. */
export type Check = {
  name: string
  command: string
  /** `factory check --quick` skips it. */
  slow?: boolean
}

/** A host path the sandbox can see. It appears at its own path unless
 *  `sandboxPath` says otherwise. */
export type Mount = {
  hostPath: string
  sandboxPath?: string
  readonly?: boolean
}

/** A mount with both paths settled. */
export type ResolvedMount = {
  hostPath: string
  sandboxPath: string
  readonly?: boolean
}

/** Variables a sandbox gets, by name. */
export type Env = Record<string, string>

/** What a toolchain or a listed skill adds to every sandbox. */
export type Contribution = {
  mounts: readonly ResolvedMount[]
  env: Env
  setup: readonly SetupStep[]
  probes: readonly Check[]
  /** The lockfiles it installs from. */
  lockfiles?: readonly Lockfile[]
}

/** A lockfile a toolchain installs from, and how to remake it. */
export type Lockfile = {
  /** Its path from the repo's root. */
  path: string
  /** The file it locks, which a merge resolves first. */
  manifest: string
  /** Rewrites it from the manifest. */
  regenerate: string
  /** Installs from it, refusing to change it. */
  install: string
}

/** A preset for one toolchain, such as `npm()`, `pnpm()` or `uv()`. */
export type Toolchain = {
  name: string
  contribute: (host: Host) => Contribution
}

/** What a project may set. Every field is optional. */
export type FactoryConfig = {
  /** The versions of the factory CLI this config works with, as a semver
   *  range such as `^0.1.0`. A CLI outside it stops before it does anything. */
  version?: string
  names?: Partial<Names>
  /** Each role's model and effort, and `subagent`, the model every agent's
   *  subagents run on. `prWriter` does nothing: the reviewer writes the pull
   *  request, on its own model. */
  models?: Partial<Record<Role, Partial<ModelChoice>>> & {
    subagent?: string
  }
  limits?: Partial<Limits>
  timeouts?: Partial<Timeouts>
  retries?: Partial<Retries>
  /** Quality gates: the host runs them in a sandbox on the base branch
   *  before the first ticket, after the implementer and the reviewer, and so
   *  does `factory check`. */
  checks?: readonly Check[]
  /** Environment health, such as dependencies installed or services
   *  answering. Only `factory check` runs them. */
  probes?: readonly Check[]
  /** Toolchain presets. Each brings its cache mounts and variables, a
   *  locked install and probes. */
  toolchains?: readonly Toolchain[]
  /** Host paths to mount beyond what the toolchains mount. */
  mounts?: readonly Mount[]
  /** Variables for the sandbox in `slot`: 0 for a run with no parallel peer,
   *  1 to the parallel limit for the others. */
  env?: (slot: number) => Env
  /** Setup steps beyond the toolchains' installs. They run after them. */
  setup?: readonly SetupStep[]
  /** A compose file in `.factory/` with the services the sandboxes use. The
   *  factory starts it before a run, waits until it's ready, and removes it
   *  with its data afterwards. */
  services?: string
  /** How many parallel slots the project can keep apart, such as one per
   *  Redis database. `limits.parallel` is capped at it. No cap when unset. */
  maxSlots?: number
  /** Skills from `~/.claude/skills`, by name, that the agents may use. Each
   *  is mounted read-only and linked into the sandbox's home. The reviewer
   *  writes the pull request with `pr` when it's listed, and the factory's
   *  own template when not. */
  skills?: readonly string[]
  /** The project's coding standards, a file in `.factory/`. The agents that
   *  write code follow it, and the reviewer holds each branch to it. */
  standards?: string
  /** Guidance appended to a workflow's prompt. The factory's prompt stays:
   *  no project can replace it. */
  instructions?: Partial<Record<Workflow, string>>
  /** How GitHub merges a ticket's pull request that passes every gate once
   *  CI passes: the reviewer met every criterion, nothing is left under "Not
   *  verified", no weakened check survived, the reviewer left no finding
   *  unfixed and the diff isn't large. The factory turns on GitHub's
   *  auto-merge, so the repo's branch protection stays the last gate; the
   *  repo must allow auto-merge. Off when unset: every pull request waits for
   *  a person. */
  autoMerge?: MergeMethod
}

/** How GitHub merges a pull request. */
export type MergeMethod = "squash" | "merge" | "rebase"

const MERGE_METHODS: readonly MergeMethod[] = ["squash", "merge", "rebase"]

/** Facts about the machine and checkout the factory runs on. */
export type Host = {
  /** The repo's root directory on the host. */
  repoRoot: string
  /** The version of the factory CLI that runs. */
  factoryVersion: string
  /** The user's real home directory. */
  home: string
  /** The host's environment variables. */
  env: Readonly<Record<string, string | undefined>>
  /** Whether a path exists. */
  exists: (path: string) => boolean
  /** Where a path really is, symlinks followed. */
  realPath: (path: string) => string
  /** What a command prints, trimmed. It throws if the command fails. */
  output: (command: readonly [string, ...string[]]) => string
  /** A text file's contents. It throws if the file can't be read. */
  read: (path: string) => string
}

/** What every sandbox gets. */
export type ResolvedSandbox = {
  mounts: readonly ResolvedMount[]
  /** The variables of the sandbox in `slot`. */
  env: (slot: number) => Env
  /** In order: the toolchains' steps, the skill links, then the project's. */
  setup: readonly SetupStep[]
}

export type ResolvedNames = Names & { baseRef: string }

/** The project's text in each workflow's prompt, by placeholder. */
export type ResolvedPrompts = {
  plan: { INSTRUCTIONS: string }
  implement: { INSTRUCTIONS: string; CHECKS: string; CODING_STANDARDS: string }
  review: {
    INSTRUCTIONS: string
    CHECKS: string
    CODING_STANDARDS: string
    LOCKFILES: string
    LOCKFILE_EXCLUDES: string
  }
  addressReview: {
    INSTRUCTIONS: string
    CHECKS: string
    CODING_STANDARDS: string
  }
  updateBranch: { INSTRUCTIONS: string; CHECKS: string; LOCKFILES: string }
  publish: { INSTRUCTIONS: string; PULL_REQUEST_GUIDE: string }
}

/** Everything a run uses, defaults applied. */
export type ResolvedFactory = {
  names: ResolvedNames
  models: Models
  limits: Limits
  timeouts: Timeouts
  retries: Retries
  checks: readonly Check[]
  probes: readonly Check[]
  sandbox: ResolvedSandbox
  /** The agent's tokens, from the per-user and project env files
   *  (agent-env.mts). Every sandbox gets them. */
  agentEnv: AgentEnv
  /** The compose file to start before a run, if the project has services. */
  services?: { composeFile: string }
  /** The highest slot a sandbox may take, if the project limits it. */
  maxSlots?: number
  /** The project's text for each workflow's prompt, as its prompt args. */
  prompts: ResolvedPrompts
  /** The toolchains' lockfiles, from the repo's root. A branch's size and
   *  the reviewer's diff leave them out. */
  lockfiles: readonly string[]
  /** Where each agent's log goes. */
  logDir: string
  /** How a pull request that passes every gate merges, if the project lets
   *  the factory turn auto-merge on. */
  autoMerge?: MergeMethod
}

// ---------------------------------------------------------------------------
// Toolchain presets
// ---------------------------------------------------------------------------

const atOwnPath = (hostPath: string, readonly?: true): ResolvedMount =>
  readonly
    ? { hostPath, sandboxPath: hostPath, readonly }
    : { hostPath, sandboxPath: hostPath }

// Every install copies from the mounted caches (a hard link can't cross a
// mount), so nothing an agent edits in its worktree reaches them. The
// lockfiles are the contract: an install that would change one fails.
const INSTALL_TIMEOUT_SECONDS = 600

export const PNPM_LOCKFILE: Lockfile = {
  path: "pnpm-lock.yaml",
  manifest: "package.json",
  regenerate: "pnpm install --prefer-offline",
  install: "pnpm install --frozen-lockfile --prefer-offline",
}

// --ignore-scripts: npm runs dependencies' install scripts by default, and a
// script that runs in every sandbox is code nobody reviewed.
export const NPM_LOCKFILE: Lockfile = {
  path: "package-lock.json",
  manifest: "package.json",
  regenerate:
    "npm install --package-lock-only --ignore-scripts --prefer-offline",
  install: "npm ci --ignore-scripts --prefer-offline",
}

export const UV_LOCKFILE: Lockfile = {
  path: "uv.lock",
  manifest: "pyproject.toml",
  regenerate: "uv lock",
  install: "uv sync --locked",
}

/**
 * pnpm, run through corepack. The store is mounted writable, because an agent
 * that adds a dependency has to fetch it, and pnpm locks it, so parallel
 * sandboxes can share it. Corepack's cache is mounted read-only: without it,
 * every sandbox would download pnpm again before it could install anything.
 */
export const pnpm = (): Toolchain => ({
  name: "pnpm",
  contribute: (host) => {
    // `pnpm store path` ends in the store's version (…/store/v10); pnpm
    // wants the directory above it.
    const store = dirname(host.output(["pnpm", "store", "path"]))
    const corepack =
      host.env["COREPACK_HOME"] ?? join(host.home, ".cache/node/corepack")
    const hasCorepack = host.exists(corepack)
    return {
      mounts: [
        atOwnPath(store),
        ...(hasCorepack ? [atOwnPath(corepack, true)] : []),
      ],
      env: {
        npm_config_store_dir: store,
        ...(hasCorepack ? { COREPACK_HOME: corepack } : {}),
      },
      setup: [
        {
          command: PNPM_LOCKFILE.install,
          timeoutSeconds: INSTALL_TIMEOUT_SECONDS,
        },
      ],
      lockfiles: [PNPM_LOCKFILE],
      probes: [
        {
          name: "pnpm runs from the mounted corepack cache",
          command: "pnpm --version",
        },
        {
          name: "pnpm uses the mounted store",
          command:
            'test "$(dirname "$(pnpm store path)")" = "$npm_config_store_dir"',
        },
      ],
    }
  },
})

/**
 * npm. Its cache is mounted writable, for the same reason as pnpm's store;
 * npm's cache is safe to share between parallel installs. Dependencies'
 * install scripts don't run, so a project whose dependencies need one adds
 * a probe that shows they work without it.
 */
export const npm = (): Toolchain => ({
  name: "npm",
  contribute: (host) => {
    const cache = host.output(["npm", "config", "get", "cache"])
    return {
      mounts: [atOwnPath(cache)],
      env: { npm_config_cache: cache },
      setup: [
        {
          command: NPM_LOCKFILE.install,
          timeoutSeconds: INSTALL_TIMEOUT_SECONDS,
        },
      ],
      lockfiles: [NPM_LOCKFILE],
      probes: [
        {
          name: "npm uses the mounted cache",
          command: 'test "$(npm config get cache)" = "$npm_config_cache"',
        },
      ],
    }
  },
})

/**
 * uv. Its cache and the Pythons it installs are mounted writable, for the
 * same reason as pnpm's store; uv locks its cache too.
 */
export const uv = (): Toolchain => ({
  name: "uv",
  contribute: (host) => {
    const cache = host.output(["uv", "cache", "dir"])
    const pythons = host.output(["uv", "python", "dir"])
    return {
      mounts: [atOwnPath(cache), atOwnPath(pythons)],
      env: { UV_CACHE_DIR: cache, UV_PYTHON_INSTALL_DIR: pythons },
      setup: [
        {
          command: UV_LOCKFILE.install,
          timeoutSeconds: INSTALL_TIMEOUT_SECONDS,
        },
      ],
      lockfiles: [UV_LOCKFILE],
      probes: [
        {
          name: "uv uses the mounted cache",
          command: 'test "$(uv cache dir)" = "$UV_CACHE_DIR"',
        },
      ],
    }
  },
})

/** Types a project's config. It returns the config unchanged. */
export const defineFactory = (config: FactoryConfig) => config

const DEFAULT_NAMES: Names = {
  baseBranch: "main",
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
}

const opus = (effort: Effort): ModelChoice => ({
  model: "claude-opus-5-5",
  effort,
})

// Subagents do the mechanical part of a job, with the reviewer and CI behind
// them. The planner reads the repo once a wave to predict conflicts.
const DEFAULT_MODELS: Models = {
  subagent: "claude-sonnet-5-5",
  planner: { model: "claude-sonnet-5-5", effort: "high" },
  implementer: opus("medium"),
  reviewer: opus("high"),
  reviewAddresser: opus("high"),
  branchUpdater: opus("high"),
  prWriter: { model: "claude-sonnet-5-5", effort: "medium" },
  preflight: { model: "claude-haiku-5-5", effort: "low" },
}

const DEFAULT_LIMITS: Limits = {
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
}

const MINUTE = 60_000

const DEFAULT_TIMEOUTS: Timeouts = {
  ticketMs: 180 * MINUTE,
  updateMs: 60 * MINUTE,
  addressMs: 120 * MINUTE,
  ciMs: 45 * MINUTE,
  ciPollMs: MINUTE,
  mergeabilityRecheckMs: 15_000,
}

const DEFAULT_RETRIES: Retries = { agentAttempts: 3, delayMs: MINUTE }

const validateChecks = (section: string, list: readonly Check[]) => {
  list.forEach((check, i) => {
    if (!check.name?.trim() || !check.command?.trim()) {
      throw new Error(`${section}[${i}] needs a name and a command.`)
    }
  })
  return [...list]
}

const checkWhole = (section: string, values: Record<string, number>) => {
  for (const [key, value] of Object.entries(values)) {
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(
        `${section}.${key} must be a positive whole number, got ${value}.`
      )
    }
  }
}

const checkPositive = (section: string, values: Record<string, number>) => {
  for (const [key, value] of Object.entries(values)) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(
        `${section}.${key} must be a positive number, got ${value}.`
      )
    }
  }
}

const isRole = (name: string): name is Role =>
  ROLES.some((role) => role === name)

/** A per-role cap's settings, each for a role the factory has. A role left
 *  out, or set to `undefined`, has no cap. */
const checkCaps = (
  cap: SessionCap,
  caps: unknown,
  check: (section: string, values: Record<string, number>) => void
): Partial<Record<Role, number>> => {
  const setting = `limits.${cap}`
  if (typeof caps !== "object" || caps === null || Array.isArray(caps)) {
    throw new Error(
      `${setting} sets a cap per role, such as { implementer: 100 }, got ${String(caps)}.`
    )
  }
  const set: Partial<Record<Role, number>> = {}
  for (const [role, value] of Object.entries(caps)) {
    if (!isRole(role)) {
      throw new Error(
        `${setting}: the factory has no "${role}" role. Its roles: ${ROLES.join(", ")}.`
      )
    }
    if (value !== undefined) set[role] = value as number
  }
  check(setting, set)
  return set
}

/** Whether `path` is `inner` or a directory above it. */
const contains = (path: string, inner: string) => {
  const rel = relative(resolve(path), resolve(inner))
  return rel === "" || !rel.startsWith("..")
}

// What `factory check` proves the sandbox can't see (see SECURITY_STEPS).
const CREDENTIALS = [".ssh", ".config/gh", ".claude"]

// The sandbox's private home is the factory's: a project's mounts can't
// show it the real home or the credentials in it.
const projectMount = (mount: Mount, home: string): ResolvedMount => {
  if (contains(mount.hostPath, home)) {
    throw new Error(
      `mounts: ${mount.hostPath} would show the sandbox your home directory.`
    )
  }
  for (const credential of CREDENTIALS.map((c) => join(home, c))) {
    if (
      contains(mount.hostPath, credential) ||
      contains(credential, mount.hostPath)
    ) {
      throw new Error(
        `mounts: ${mount.hostPath} would show the sandbox your credentials.`
      )
    }
  }
  return { ...mount, sandboxPath: mount.sandboxPath ?? mount.hostPath }
}

const checkSlot = (slot: number, maxSlots: number | undefined) => {
  if (
    Number.isInteger(slot) &&
    slot >= 0 &&
    (maxSlots === undefined || slot <= maxSlots)
  ) {
    return
  }
  throw new Error(
    maxSlots === undefined
      ? `Sandbox slot must be a whole number from 0, got ${slot}.`
      : `Sandbox slot must be 0 to ${maxSlots}, got ${slot}.`
  )
}

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

/** What a listed skill adds to every sandbox. Skills live in the real home,
 *  which the sandbox can't see, so the skill's real directory is mounted
 *  read-only and a setup step links it into the sandbox's own
 *  `~/.claude/skills`, where Claude Code looks for skills. */
const skillContribution = (name: string, host: Host): Contribution => {
  if (!/^[\w.-]+$/u.test(name) || name === "." || name === "..") {
    throw new Error(`skills: "${name}" isn't a skill's directory name.`)
  }
  const link = join(host.home, ".claude/skills", name)
  const file = join(link, "SKILL.md")
  if (!host.exists(file)) {
    throw new Error(`skills: the ${name} skill is missing: no ${file}.`)
  }
  const real = host.realPath(link)
  // A skill may live in ~/.claude/skills, but its real directory can't show
  // the sandbox the home or a credential, as a project's mount can't.
  const skillsDir = join(host.home, ".claude/skills")
  const inSkillsDir = contains(skillsDir, real) && resolve(real) !== skillsDir
  const exposes =
    contains(real, host.home) ||
    CREDENTIALS.map((c) => join(host.home, c)).some(
      (credential) => contains(real, credential) || contains(credential, real)
    )
  if (exposes && !inSkillsDir) {
    throw new Error(
      `skills: the ${name} skill is at ${real}, which would show the sandbox your home or credentials.`
    )
  }
  const linked = `$HOME/.claude/skills/${name}`
  return {
    mounts: [atOwnPath(real, true)],
    env: {},
    setup: [
      {
        command: `mkdir -p "$HOME/.claude/skills" && ln -sfn ${shellQuote(real)} "${linked}"`,
      },
    ],
    probes: [
      {
        name: `the ${name} skill is linked into the sandbox's home`,
        command: `test -f "${linked}/SKILL.md"`,
      },
    ],
  }
}

const PR_SKILL_GUIDE =
  "Use the `pr` skill: invoke it, and write the body with its template and guidance: **Summary**, **Evidence**, **Merge Danger**."

// For a project that doesn't list the `pr` skill.
const BUILT_IN_PR_GUIDE = `Write the body with this template:

\`\`\`markdown
## Summary

<the smallest view that makes the change clear: pseudocode, a call tree, a file tree, a diff sketch or a Mermaid diagram, next to a line or two of text>

## Evidence

- **Before:** <the failing test run or output>
  **After:** <the passing test run or output>

## Merge Danger

**Door:** <one-way or two-way>

<optional: why>

**Blast Radius:** <one word>

<optional: what the merge could break>
\`\`\`

- **Summary**: skip preambles, keep prose brief, and show only the calls, files and states the reader needs.
- **Evidence**: a test that fails before the change and passes after it is the best evidence; show it as pseudocode if that's clearer.
- **Merge Danger**: a two-way door is cheap to roll back; destructive or hard-to-reverse changes are one-way doors. The blast radius is what the change could affect: consumers, data, layout, other apps.`

/** What a toolchain or a listed skill adds, and where it came from. */
type Source = { name: string; contribution: Contribution }

/** The sandbox: the toolchains' and skills' contributions, then the
 *  project's own. */
const resolveSandbox = (
  config: FactoryConfig,
  host: Host,
  sources: readonly Source[]
): ResolvedSandbox => {
  // Which toolchain sets each variable. A project's `env` can't repoint
  // them, nor move the sandbox's private home.
  const owners = new Map([
    ["HOME", "the factory"],
    ...sources.flatMap(({ name, contribution }) =>
      Object.keys(contribution.env).map((key): [string, string] => [key, name])
    ),
  ])
  const toolchainEnv: Env = Object.assign(
    {},
    ...sources.map((t) => t.contribution.env)
  )
  return {
    mounts: [
      ...sources.flatMap((t) => t.contribution.mounts),
      ...(config.mounts ?? []).map((m) => projectMount(m, host.home)),
    ],
    env: (slot) => {
      checkSlot(slot, config.maxSlots)
      const projectEnv = config.env?.(slot) ?? {}
      for (const key of Object.keys(projectEnv)) {
        const owner = owners.get(key)
        if (owner) throw new Error(`env can't set ${key}: ${owner} sets it.`)
      }
      return { ...toolchainEnv, ...projectEnv }
    },
    setup: [
      ...sources.flatMap((t) => t.contribution.setup),
      ...(config.setup ?? []),
    ],
  }
}

const NO_STANDARDS =
  "The project has no coding standards file. Hold the diff to the conventions of the code around it, and to what `AGENTS.md` or `CLAUDE.md` says."

/** The project's standards file in `.factory/`, for every agent that writes
 *  code and for the reviewer, who holds the branch to it. */
const readStandards = (file: string | undefined, host: Host) => {
  if (file === undefined) return NO_STANDARDS
  const path = join(host.repoRoot, ".factory", file)
  try {
    return host.read(path)
  } catch (error) {
    throw new Error(`standards: can't read ${path}.`, { cause: error })
  }
}

/** A workflow's instructions as the end of its prompt, or nothing. */
const instructionsText = (text: string | undefined) =>
  text?.trim()
    ? [
        "# THIS PROJECT",
        "",
        "The project adds this guidance for this step. Where it conflicts with the rules above, the rules above win.",
        "",
        text.trim(),
      ].join("\n")
    : ""

const inlineCode = (text: string) => `\`${text}\``

/** How the reviewer reads the lockfiles it leaves out of the diff. */
const reviewLockfiles = (lockfiles: readonly Lockfile[], baseRef: string) =>
  lockfiles.length === 0
    ? ""
    : `The lockfiles are left out: check them with ${inlineCode(`git diff ${baseRef}...HEAD -- ${lockfiles.map((l) => l.path).join(" ")}`)} if a dependency changed.`

/** How the branch updater resolves a conflicting lockfile. */
const mergeLockfiles = (lockfiles: readonly Lockfile[], baseRef: string) =>
  lockfiles.length === 0
    ? ""
    : [
        `Don't merge a lockfile's hunks by hand. Resolve the file it locks first, take \`${baseRef}\`'s lockfile (\`git checkout --theirs <lockfile>\`), then regenerate it:`,
        "",
        ...lockfiles.map(
          (l) =>
            `- ${inlineCode(l.path)}: resolve ${inlineCode(l.manifest)}, then run ${inlineCode(l.regenerate)}`
        ),
        "",
        "The sandbox was installed from the branch before the merge. If a lockfile changed, install from it again before the checks:",
        "",
        ...lockfiles.map(
          (l) => `- ${inlineCode(l.path)}: ${inlineCode(l.install)}`
        ),
      ].join("\n")

const resolvePrompts = (
  config: FactoryConfig,
  host: Host,
  baseRef: string,
  lockfiles: readonly Lockfile[],
  checks: readonly Check[],
  pullRequestGuide: string
): ResolvedPrompts => {
  const instructions = config.instructions ?? {}
  for (const key of Object.keys(instructions)) {
    if (!isWorkflow(key)) {
      throw new Error(`instructions: the factory has no "${key}" workflow.`)
    }
  }
  const instructionsArg = (workflow: Workflow) => ({
    INSTRUCTIONS: instructionsText(instructions[workflow]),
  })
  const CHECKS = checksPrompt({ checks })
  // The agents that write the code read the rules the reviewer holds it to,
  // so the reviewer's turns go to the spec, not to rework.
  const CODING_STANDARDS = readStandards(config.standards, host)
  return {
    plan: instructionsArg("plan"),
    implement: { ...instructionsArg("implement"), CHECKS, CODING_STANDARDS },
    review: {
      ...instructionsArg("review"),
      CHECKS,
      CODING_STANDARDS,
      LOCKFILES: reviewLockfiles(lockfiles, baseRef),
      LOCKFILE_EXCLUDES: lockfiles.map((l) => `':!${l.path}'`).join(" "),
    },
    addressReview: {
      ...instructionsArg("addressReview"),
      CHECKS,
      CODING_STANDARDS,
    },
    updateBranch: {
      ...instructionsArg("updateBranch"),
      CHECKS,
      LOCKFILES: mergeLockfiles(lockfiles, baseRef),
    },
    publish: {
      ...instructionsArg("publish"),
      PULL_REQUEST_GUIDE: pullRequestGuide,
    },
  }
}

const PACKAGE_NAME = "@tirso0882/factory"

/** Stops a CLI the project's `version` range doesn't accept. */
export const checkVersion = (range: string | undefined, installed: string) => {
  if (range === undefined) return
  if (semver.validRange(range) === null) {
    throw new Error(`version: "${range}" isn't a semver range.`)
  }
  if (!semver.satisfies(installed, range)) {
    throw new Error(
      [
        `This project needs factory ${range}, but ${installed} is installed.`,
        `Install a version it accepts: npm install -g "${PACKAGE_NAME}@${range}"`,
      ].join("\n")
    )
  }
}

/** The variables the sandbox in `slot` gets: the toolchains', the
 *  project's `env` and the agent's env files, over the rest. */
export const sandboxEnv = (factory: ResolvedFactory, slot: number): Env => ({
  ...factory.sandbox.env(slot),
  ...factory.agentEnv.values,
})

/** The settings a run uses: `config`, defaults filled in, for `host`. */
export const resolveFactory = (
  config: FactoryConfig,
  host: Host
): ResolvedFactory => {
  // First: a config for another version may not mean what this one reads.
  checkVersion(config.version, host.factoryVersion)
  const names = { ...DEFAULT_NAMES, ...config.names }
  const models = {
    ...DEFAULT_MODELS,
    subagent: config.models?.subagent ?? DEFAULT_MODELS.subagent,
  }
  for (const role of ROLES) {
    models[role] = { ...DEFAULT_MODELS[role], ...config.models?.[role] }
  }
  const { maxTurns, maxBudgetUsd, stopAtLimitUsage, ...counts } = {
    ...DEFAULT_LIMITS,
    ...config.limits,
  }
  const { maxSlots } = config
  const timeouts = { ...DEFAULT_TIMEOUTS, ...config.timeouts }
  const retries = { ...DEFAULT_RETRIES, ...config.retries }
  checkWhole("limits", counts)
  const limits: Limits = {
    ...counts,
    // Claude Code takes whole turns, and any positive spend.
    maxTurns: checkCaps("maxTurns", maxTurns, checkWhole),
    maxBudgetUsd: checkCaps("maxBudgetUsd", maxBudgetUsd, checkPositive),
  }
  if (stopAtLimitUsage !== undefined) {
    if (!(stopAtLimitUsage >= 0 && stopAtLimitUsage <= 1)) {
      throw new Error(
        `limits.stopAtLimitUsage is a fraction of the subscription's limit, from 0 to 1, such as 0.9, got ${stopAtLimitUsage}.`
      )
    }
    limits.stopAtLimitUsage = stopAtLimitUsage
  }
  checkPositive("timeouts", timeouts)
  checkWhole("retries", { agentAttempts: retries.agentAttempts })
  checkPositive("retries", { delayMs: retries.delayMs })
  if (maxSlots !== undefined && (!Number.isInteger(maxSlots) || maxSlots < 1)) {
    throw new Error(
      `maxSlots must be a positive whole number, got ${maxSlots}.`
    )
  }
  const { autoMerge } = config
  if (autoMerge !== undefined && !MERGE_METHODS.includes(autoMerge)) {
    throw new Error(
      `autoMerge is how GitHub merges a pull request that passes every gate: "squash", "merge" or "rebase", got ${JSON.stringify(autoMerge)}. Leave it out to merge by hand.`
    )
  }
  // The toolchains, then the skills.
  const sources: Source[] = [
    ...(config.toolchains ?? []).map((t) => ({
      name: `the ${t.name} toolchain`,
      contribution: t.contribute(host),
    })),
    ...[...new Set(config.skills)].map((name) => ({
      name: `the ${name} skill`,
      contribution: skillContribution(name, host),
    })),
  ]
  const baseRef = `origin/${names.baseBranch}`
  const lockfiles = sources.flatMap((s) => s.contribution.lockfiles ?? [])
  const checks = validateChecks("checks", config.checks ?? [])
  const pullRequestGuide = config.skills?.includes("pr")
    ? PR_SKILL_GUIDE
    : BUILT_IN_PR_GUIDE
  return {
    names: { ...names, baseRef },
    models,
    limits: { ...limits, parallel: capParallel({ maxSlots }, limits.parallel) },
    timeouts,
    retries,
    checks,
    probes: validateChecks("probes", [
      ...sources.flatMap((t) => t.contribution.probes),
      ...(config.probes ?? []),
    ]),
    sandbox: resolveSandbox(config, host, sources),
    agentEnv: resolveAgentEnv(host),
    ...(config.services === undefined
      ? {}
      : {
          services: {
            composeFile: join(host.repoRoot, ".factory", config.services),
          },
        }),
    ...(maxSlots === undefined ? {} : { maxSlots }),
    prompts: resolvePrompts(
      config,
      host,
      baseRef,
      lockfiles,
      checks,
      pullRequestGuide
    ),
    lockfiles: lockfiles.map((l) => l.path),
    logDir: join(host.repoRoot, ".factory", "logs"),
    ...(autoMerge === undefined ? {} : { autoMerge }),
  }
}

/** `parallel` slots, capped at the project's `maxSlots` if it has one. */
export const capParallel = (
  factory: Pick<ResolvedFactory, "maxSlots">,
  parallel: number
) =>
  factory.maxSlots === undefined
    ? parallel
    : Math.min(parallel, factory.maxSlots)

/** The configured checks as the agents' prompts list them. */
export const checksPrompt = (factory: Pick<ResolvedFactory, "checks">) =>
  [
    "```bash",
    ...factory.checks.map((c) => `${c.command}  # ${c.name}`),
    "```",
  ].join("\n")

/** One step of `factory check`: a shell command, or the scan of the
 *  sandbox's environment for host secrets and the canary. */
export type CheckStep =
  | { kind: "command"; name: string; command: string }
  | { kind: "env-leaks"; name: string }

// The factory's own guarantees. They aren't config: a project can't drop them.
const SECURITY_STEPS: readonly CheckStep[] = [
  {
    kind: "command",
    name: "the home directory is private",
    // The sandbox has its own ~/.claude (the skill links), so look for a file
    // only the host's has. Then for folders the group or others can write:
    // swc won't run from under one, and a project shouldn't need a setup step
    // to fix the home the factory made. find -H looks in the home even if it's
    // a link, but follows no link under it: the skill links point at folders
    // the factory didn't make. A folder find can't look in fails the step
    // too, as what's under it goes unchecked, but not before the step names
    // every open folder it found.
    command: [
      'test ! -e "$HOME/.ssh" && test ! -e "$HOME/.claude/CLAUDE.md" && test ! -e "$HOME/.config/gh" && {',
      "open=$(find -H \"$HOME\" -type d \\( -perm -020 -o -perm -002 \\) -exec printf '%s can be written by the group or others. Make it private with chmod go-w.\\n' {} +)",
      "scanned=$?",
      'test -z "$open" || printf \'%s\\n\' "$open"',
      'test "$scanned" -eq 0 && test -z "$open"',
      "}",
    ].join("\n"),
  },
  {
    kind: "command",
    name: "the repo's .env is not in the worktree",
    command: "test ! -e .env",
  },
  { kind: "env-leaks", name: "no host secret or canary reaches the sandbox" },
]

/** What `factory check` runs, in order: the probes, the checks, then the
 *  security checks. `quick` skips the probes and checks marked slow. */
export const checkPlan = (
  factory: Pick<ResolvedFactory, "checks" | "probes">,
  { quick }: { quick: boolean }
): CheckStep[] => [
  ...[...factory.probes, ...factory.checks]
    .filter((check) => !(quick && check.slow))
    .map(({ name, command }) => ({ kind: "command" as const, name, command })),
  ...SECURITY_STEPS,
]

/** A time limit for a public comment: "3-hour", or "90-minute". */
export const limitText = (ms: number) =>
  ms % (60 * MINUTE) === 0
    ? `${ms / (60 * MINUTE)}-hour`
    : `${Math.round(ms / MINUTE)}-minute`

const forFilename = (text: string) =>
  text.toLowerCase().replaceAll(/[^a-z0-9_.-]/gu, "-")

/** The log of agent `name` on `branch`, in `logDir`. */
export const logFile = (logDir: string, branch: string, name: string) => ({
  type: "file" as const,
  path: join(logDir, `${forFilename(branch)}-${forFilename(name)}.log`),
})

/** The copy of session `id`'s transcript, or of its subagent `agent`'s, for
 *  `role` on `branch`, in `logDir`: beside that agent's log. */
export const transcriptFile = (
  logDir: string,
  branch: string,
  role: Role,
  id: string,
  agent?: string
) =>
  join(
    logDir,
    `${[branch, role, id, ...(agent === undefined ? [] : [agent])]
      .map(forFilename)
      .join("-")}.jsonl`
  )
