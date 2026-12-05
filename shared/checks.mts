// The host runs the project's checks in a ticket's sandbox, and waits for CI
// on the pushed branch, rather than taking the agent's word that they pass,
// and scans the branch for a check it weakens after each. It hands a failure
// or a finding back to be fixed.

import type { Sandbox } from "@ai-hero/sandcastle"
import { type CiResult, MAX_LOG_CHARS, MAX_LOG_CHARS_PER_CHECK } from "./ci.mts"
import type { Check } from "./factory.mts"
import { TicketFailure } from "./failures.mts"
import { until } from "./until.mts"
import {
  type Finding,
  findingList,
  newFindings,
  weakenedChecks,
} from "./weakened-checks.mts"

/** One check's run: how it exited and what it printed. */
export type CheckResult = { name: string; exitCode: number; output: string }

/** Run each check in `box`, in order, every one even after a failure. */
export const runChecks = async (
  box: Pick<Sandbox, "exec">,
  checks: readonly Check[],
  signal: AbortSignal
): Promise<CheckResult[]> => {
  const results: CheckResult[] = []
  for (const { name, command } of checks) {
    const result = await until(box.exec(command), signal)
    results.push({
      name,
      exitCode: result.exitCode,
      output: `${result.stdout}\n${result.stderr}`.trim(),
    })
  }
  return results
}

/** Those of `checks` whose run in `results` exited 0. */
export const passedChecks = (
  checks: readonly Check[],
  results: readonly CheckResult[]
) =>
  checks.filter(({ name }) =>
    results.some((result) => result.name === name && result.exitCode === 0)
  )

/** The failed checks' output for the implementer, newest lines kept. */
const failureLog = (failed: readonly CheckResult[]) =>
  failed
    .map(
      ({ name, exitCode, output }) =>
        `## ${name}: exit ${exitCode}\n\n${output.slice(-MAX_LOG_CHARS_PER_CHECK)}`
    )
    .join("\n\n")
    .slice(-MAX_LOG_CHARS)

/** Lines of a failed check's output a person sees, newest last. */
export const MAX_CHECK_OUTPUT_LINES = 40

/** "The a check fails", or with `still` "The a and b checks still fail". */
export const failedChecksSentence = (
  failed: readonly CheckResult[],
  { still = false } = {}
) => {
  const names = failed.map(({ name }) => name)
  const last = names.pop()!
  const verb = `${still ? "still " : ""}${names.length === 0 ? "fails" : "fail"}`
  return names.length === 0
    ? `The ${last} check ${verb}`
    : `The ${names.join(", ")} and ${last} checks ${verb}`
}

/**
 * Each check's exit code and the end of its output, for the pull request's
 * evidence: what the host saw, not what an agent says it saw.
 */
export const checkResultsText = (results: readonly CheckResult[]) =>
  results
    .map(
      ({ name, exitCode, output }) =>
        `## ${name}: exit ${exitCode}\n\n${
          output === ""
            ? "(no output)"
            : output.split("\n").slice(-MAX_CHECK_OUTPUT_LINES).join("\n")
        }`
    )
    .join("\n\n")

/** The weakened checks for the implementer, by file and line. */
const findingsLog = (findings: readonly Finding[]) =>
  [
    "## Weakened checks",
    "",
    "The branch adds these. Take each out, or have a suppression say why it's right in a comment on its line or the line above. No reason excuses a skipped or focused test, or a deleted test file.",
    "",
    findingList(findings),
  ].join("\n")

/**
 * Run the checks, and scan `diff()`, the branch's diff, for a check it
 * weakens, until both are clean. On a failure or a finding `fix` gets them,
 * up to `maxFixes` times, and says whether it committed a fix. A check that
 * still fails hands the ticket to a person; a finding that survives is
 * returned, for the pull request to list, with the last run's results.
 */
export const untilChecksPass = async (
  box: Pick<Sandbox, "exec">,
  checks: readonly Check[],
  maxFixes: number,
  signal: AbortSignal,
  diff: () => string,
  fix: (failure: string, attempt: number) => Promise<boolean>
): Promise<{ findings: Finding[]; results: CheckResult[] }> => {
  for (let fixes = 0; ; fixes++) {
    const results = await runChecks(box, checks, signal)
    const failed = results.filter(({ exitCode }) => exitCode !== 0)
    const findings = weakenedChecks(diff())
    if (failed.length === 0 && findings.length === 0) {
      return { findings, results }
    }
    if (fixes === maxFixes) {
      if (failed.length === 0) return { findings, results }
      throw new TicketFailure(
        `${failedChecksSentence(failed, { still: true })} after ${maxFixes} fix attempts.`
      )
    }
    const failure = [
      ...(failed.length === 0 ? [] : [failureLog(failed)]),
      ...(findings.length === 0 ? [] : [findingsLog(findings)]),
    ].join("\n\n")
    if (!(await fix(failure, fixes + 1))) {
      if (failed.length === 0) return { findings, results }
      throw new TicketFailure(
        "The checks failed, and the implementer committed no fix."
      )
    }
  }
}

/**
 * Wait for CI with `ci()`, and scan `diff()`, the branch's diff, for a check
 * it weakens, until CI passes and the branch adds no finding beyond the
 * `known` ones, which a person already has listed. On a failure or a new
 * finding `fix` gets them, up to `maxFixes` times, and says whether it
 * committed, and pushed, a fix. CI that still fails hands the ticket to a
 * person; a finding that survives doesn't. The branch's findings at the end,
 * known and new, for the pull request to list.
 */
export const untilCiPasses = async (
  maxFixes: number,
  known: readonly Finding[],
  ci: () => Promise<CiResult>,
  diff: () => string,
  fix: (failure: string, attempt: number) => Promise<boolean>
): Promise<Finding[]> => {
  for (let fixes = 0; ; fixes++) {
    const findings = weakenedChecks(diff())
    const fresh = newFindings(findings, known)
    const result = await ci()
    if (result.passed && fresh.length === 0) return findings
    if (fixes === maxFixes) {
      if (result.passed) return findings
      throw new TicketFailure(`CI still fails after ${maxFixes} fix attempts.`)
    }
    const failure = [
      ...(result.passed
        ? []
        : [`CI failed on the pushed branch.\n\n${result.log}`]),
      ...(fresh.length === 0 ? [] : [findingsLog(fresh)]),
    ].join("\n\n")
    if (!(await fix(failure, fixes + 1))) {
      if (result.passed) return findings
      throw new TicketFailure(
        "CI failed, and the implementer committed no fix."
      )
    }
  }
}
