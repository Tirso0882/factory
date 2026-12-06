// The replay bench: `factory bench` replays the reviewer on past branches
// whose defects we know, and counts how many of them it fixes, and at what
// cost. A bench case is a folder in `.factory/bench/<name>/`: its case.json
// names the commit to replay and the probes, commands that exit 0 once a
// defect is fixed. Pure: the host's git and sandboxes stay in
// workflows/bench/bench.mts.

import { join } from "node:path"
import { z } from "zod"
import { until } from "./until.mts"
import type { SessionUsage } from "./usage.mts"

/** Where a project's bench cases live, from its root. */
export const BENCH_DIR = ".factory/bench"

/** The file in each case's folder that says what it replays. */
export const CASE_FILE = "case.json"

const probe = z.object({
  name: z.string().trim().min(1),
  command: z.string().trim().min(1),
})

const benchCase = z.object({
  /** The issue the replayed branch builds: the reviewer's spec. */
  issue: z.number().int().positive(),
  /** The implementer's last commit before review. */
  commit: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/, "give the commit as a hex SHA, 7 to 40 digits"),
  /** What to fetch from origin to get the commit, such as `pull/100/head`. */
  fetch: z.string().trim().min(1).optional(),
  probes: z
    .array(probe)
    .min(1, "add at least one probe")
    .superRefine((probes, context) => {
      const seen = new Set<string>()
      for (const { name } of probes) {
        if (seen.has(name)) {
          context.addIssue({
            code: "custom",
            message: `two probes are named ${name}`,
          })
        }
        seen.add(name)
      }
    }),
})

export type BenchCase = z.infer<typeof benchCase>

/** The case a case.json describes. It throws, naming each field that's
 *  wrong. */
export const parseCase = (text: string): BenchCase => {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (error) {
    throw new Error(
      `${CASE_FILE} isn't JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    )
  }
  const parsed = benchCase.safeParse(json)
  if (parsed.success) return parsed.data
  const issues = parsed.error.issues.map(
    ({ path, message }) => `${path.join(".") || "(top)"}: ${message}`
  )
  throw new Error(`${CASE_FILE} is invalid: ${issues.join("; ")}.`)
}

/** Make sure `commit` is here, fetching what the case names from origin
 *  when it isn't. `git` runs git and returns what it printed. */
export const ensureCommit = (
  git: (...args: string[]) => string,
  { commit, fetch }: Pick<BenchCase, "commit" | "fetch">
) => {
  const here = () => {
    try {
      git("rev-parse", "--verify", "--quiet", `${commit}^{commit}`)
      return true
    } catch {
      return false
    }
  }
  if (here()) return
  const short = commit.slice(0, 12)
  if (fetch === undefined) {
    throw new Error(
      `there's no commit ${short} here: add fetch to ${CASE_FILE}, such as "pull/100/head".`
    )
  }
  try {
    git("fetch", "--quiet", "--no-tags", "origin", fetch)
  } catch (error) {
    const why = (error instanceof Error ? error.message : String(error))
      .trim()
      .split("\n")[0]
    throw new Error(
      `fetching origin's ${fetch} failed: ${why}. Fix fetch in ${CASE_FILE}.`,
      { cause: error }
    )
  }
  if (!here()) {
    throw new Error(
      `commit ${short} isn't in origin's ${fetch}: fix fetch or commit in ${CASE_FILE}.`
    )
  }
}

/** A probe's run: caught when it exited 0, its defect fixed. */
export type ProbeResult = { name: string; caught: boolean }

/** Run each probe with `exec`, in order. A probe that exits 0 caught its
 *  defect: the defect is fixed. */
export const runProbes = async (
  exec: (command: string) => Promise<{ exitCode: number }>,
  probes: BenchCase["probes"],
  signal: AbortSignal
) => {
  const results: ProbeResult[] = []
  for (const { name, command } of probes) {
    const { exitCode } = await until(exec(command), signal)
    results.push({ name, caught: exitCode === 0 })
  }
  return results
}

/** The cases to run, in name order: every one of `available`, or `only`. */
export const pickCases = (available: readonly string[], only?: string) => {
  const names = [...available].sort()
  if (names.length === 0) {
    throw new Error(
      `There's no bench case: add a folder to ${BENCH_DIR}/ with a ${CASE_FILE}.`
    )
  }
  if (only === undefined) return names
  if (!names.includes(only)) {
    throw new Error(
      `factory bench --case ${only}: there's no ${BENCH_DIR}/${only}/. The cases: ${names.join(", ")}.`
    )
  }
  return [only]
}

/** What a case's agent sessions cost together. A session that ended
 *  without a result line is unknown and adds nothing. */
export type CaseUsage = {
  costUsd: number
  tokens: number
  turns: number
  sessions: number
  unknown: number
}

/** The sessions' usage, each counted once, at its last result line. */
export const caseUsage = (sessions: readonly SessionUsage[]): CaseUsage => {
  const usage = { costUsd: 0, tokens: 0, turns: 0, sessions: 0, unknown: 0 }
  for (const session of sessions) {
    usage.sessions++
    if (session.costUsd === undefined) usage.unknown++
    else {
      usage.costUsd += session.costUsd
      usage.tokens += session.tokens ?? 0
      usage.turns += session.turns ?? 0
    }
  }
  return usage
}

/** One case's run: a probe is caught when it exits 0 after the replay. */
export type CaseResult =
  | {
      name: string
      status: "ran"
      issue: number
      commit: string
      /** The replay's local branch, with the reviewer's commits on it. */
      branch: string
      probes: ProbeResult[]
      checks: { name: string; exitCode: number }[]
      usage: CaseUsage
    }
  | { name: string; status: "failed"; error: string; usage: CaseUsage }

const caughtCount = (probes: readonly ProbeResult[]) =>
  probes.filter(({ caught }) => caught).length

const checksPass = (checks: readonly { exitCode: number }[]) =>
  checks.every(({ exitCode }) => exitCode === 0)

const total = (results: readonly CaseResult[]) => {
  const sum = {
    caught: 0,
    probes: 0,
    /** The cases whose checks all pass. */
    checksPass: 0,
    failed: 0,
    costUsd: 0,
    tokens: 0,
    turns: 0,
    unknownSessions: 0,
  }
  for (const result of results) {
    if (result.status === "ran") {
      sum.caught += caughtCount(result.probes)
      sum.probes += result.probes.length
      if (checksPass(result.checks)) sum.checksPass++
    } else sum.failed++
    sum.costUsd += result.usage.costUsd
    sum.tokens += result.usage.tokens
    sum.turns += result.usage.turns
    sum.unknownSessions += result.usage.unknown
  }
  return sum
}

/** What the bench writes to its log file, for two runs to compare. */
export const benchReport = (results: readonly CaseResult[]) => ({
  cases: results.map((result) =>
    result.status === "ran"
      ? { ...result, checksPass: checksPass(result.checks) }
      : result
  ),
  total: total(results),
})

const costText = (costUsd: number, unknown: number) =>
  `$${costUsd.toFixed(2)}${unknown > 0 ? "+?" : ""}`

const tokensText = (tokens: number) =>
  tokens >= 1_000_000
    ? `${(tokens / 1_000_000).toFixed(1)}M`
    : tokens >= 1000
      ? `${Math.round(tokens / 1000)}k`
      : String(tokens)

/** The bench's results as the command prints them: a row per case, then the
 *  total, then what went wrong in each failed case. */
export const benchTable = (results: readonly CaseResult[]) => {
  const sum = total(results)
  const rows = [
    ["case", "caught", "checks", "cost", "tokens", "turns"],
    ...results.map((result) => [
      result.name,
      result.status === "ran"
        ? `${caughtCount(result.probes)}/${result.probes.length}`
        : "failed",
      result.status === "ran"
        ? checksPass(result.checks)
          ? "pass"
          : "fail"
        : "",
      costText(result.usage.costUsd, result.usage.unknown),
      tokensText(result.usage.tokens),
      String(result.usage.turns),
    ]),
    [
      "total",
      `${sum.caught}/${sum.probes}`,
      "",
      costText(sum.costUsd, sum.unknownSessions),
      tokensText(sum.tokens),
      String(sum.turns),
    ],
  ]
  const widths = rows[0]!.map((_, column) =>
    Math.max(...rows.map((row) => row[column]!.length))
  )
  const errors = results.flatMap((result) =>
    result.status === "failed" ? [`✗ ${result.name}: ${result.error}`] : []
  )
  return [
    ...rows.map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column]!))
        .join("  ")
        .trimEnd()
    ),
    ...(errors.length === 0 ? [] : ["", ...errors]),
  ]
}

/** The bench's log file in `logDir`, named by when it ran. */
export const benchLogFile = (logDir: string, startedAt: Date) =>
  join(
    logDir,
    `bench-${startedAt
      .toISOString()
      .replace(/\.\d+Z$/, "Z")
      .replaceAll(":", "-")}.json`
  )
