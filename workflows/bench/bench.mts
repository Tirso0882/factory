// `factory bench`: replay the reviewer on each bench case's commit, as
// `factory --review` does, then run the case's probes and the project's
// checks in the replay's sandbox, with the case's folder copied in and left
// uncommitted. Nothing leaves the machine: each replay is a local branch, and
// the results go to the terminal and to a JSON file in the logs.

import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import {
  BENCH_DIR,
  CASE_FILE,
  type CaseResult,
  benchLogFile,
  benchReport,
  benchTable,
  caseUsage,
  ensureCommit,
  parseCase,
  pickCases,
  runProbes,
} from "../../shared/bench.mts"
import { runChecks } from "../../shared/checks.mts"
import type { ResolvedFactory } from "../../shared/factory.mts"
import { git } from "../../shared/host.mts"
import { runUsage } from "../../shared/usage.mts"
import { replayReview } from "../review/replay.mts"

/** The case folders in `benchDir`. */
const caseNames = (benchDir: string) =>
  existsSync(benchDir)
    ? readdirSync(benchDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : []

/** Replay case `name`, from its folder in `benchDir`. */
const runCase = async (
  factory: ResolvedFactory,
  benchDir: string,
  name: string,
  signal: AbortSignal
) => {
  const folder = join(benchDir, name)
  const file = join(folder, CASE_FILE)
  if (!existsSync(file)) {
    throw new Error(
      `there's no ${CASE_FILE}: add one to ${BENCH_DIR}/${name}/, or remove the folder.`
    )
  }
  const benchCase = parseCase(readFileSync(file, "utf8"))
  ensureCommit(git, benchCase)
  console.log(`\n=== ${name} ===\n`)
  const { branch, after } = await replayReview(
    factory,
    benchCase.commit,
    benchCase.issue,
    signal,
    async (box) => {
      // After the review, so the reviewer never sees the probes.
      cpSync(folder, join(box.worktreePath, BENCH_DIR, name), {
        recursive: true,
      })
      const probes = await runProbes(
        (command) => box.exec(command),
        benchCase.probes,
        signal
      )
      const checks = await runChecks(box, factory.checks, signal)
      return { probes, checks }
    }
  )
  return {
    issue: benchCase.issue,
    commit: benchCase.commit,
    branch,
    probes: after.probes,
    checks: after.checks.map(({ name, exitCode }) => ({ name, exitCode })),
  }
}

/**
 * Run the bench cases in `<root>/.factory/bench/`, or only `only`, one after
 * another. A case that fails, such as one whose commit can't be fetched,
 * fails alone. Prints the table, writes the JSON, and says whether every
 * case ran.
 */
export const runBench = async (
  factory: ResolvedFactory,
  root: string,
  only: string | undefined,
  signal: AbortSignal
) => {
  const startedAt = new Date()
  const benchDir = join(root, BENCH_DIR)
  const results: CaseResult[] = []
  for (const name of pickCases(caseNames(benchDir), only)) {
    if (signal.aborted) break
    const before = runUsage.sessions().length
    const usage = () => caseUsage(runUsage.sessions().slice(before))
    try {
      const ran = await runCase(factory, benchDir, name, signal)
      results.push({ name, status: "ran", ...ran, usage: usage() })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`  ✗ ${name}: ${message}`)
      results.push({ name, status: "failed", error: message, usage: usage() })
    }
  }

  const file = benchLogFile(factory.logDir, startedAt)
  mkdirSync(factory.logDir, { recursive: true })
  writeFileSync(
    file,
    `${JSON.stringify({ startedAt: startedAt.toISOString(), ...benchReport(results) }, null, 2)}\n`
  )
  console.log("\n=== Bench ===\n")
  for (const line of benchTable(results)) console.log(line)
  console.log(`\nThe results are in ${file}.`)
  return results.every((result) => result.status === "ran")
}
