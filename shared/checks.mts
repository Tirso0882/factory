// The host runs the project's checks in a ticket's sandbox, rather than
// taking the agent's word that they pass, and hands a failure back to be
// fixed the way it hands back CI's.

import type { Sandbox } from "@ai-hero/sandcastle"
import { MAX_LOG_CHARS, MAX_LOG_CHARS_PER_CHECK } from "./ci.mts"
import type { Check } from "./factory.mts"
import { TicketFailure } from "./failures.mts"

/** One check's run: how it exited and what it printed. */
export type CheckResult = { name: string; exitCode: number; output: string }

/** `running`, or the signal's reason once it aborts. `exec()` takes no
 *  signal: what it started ends when the sandbox closes. */
const until = <T,>(running: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) return abort()
    signal.addEventListener("abort", abort, { once: true })
    running.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", abort)
    })
  })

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

/** The failed checks' output for the implementer, newest lines kept. */
const failureLog = (failed: readonly CheckResult[]) =>
  failed
    .map(
      ({ name, exitCode, output }) =>
        `## ${name}: exit ${exitCode}\n\n${output.slice(-MAX_LOG_CHARS_PER_CHECK)}`
    )
    .join("\n\n")
    .slice(-MAX_LOG_CHARS)

/** "the a check", "the a and b checks", "the a, b and c checks". */
const checkNames = (failed: readonly CheckResult[]) => {
  const names = failed.map(({ name }) => name)
  const last = names.pop()!
  return names.length === 0
    ? `The ${last} check still fails`
    : `The ${names.join(", ")} and ${last} checks still fail`
}

/**
 * Run the checks until they all pass. On a failure `fix` gets the failed
 * checks' output, up to `maxFixes` times; a check that still fails after
 * that hands the ticket to a person.
 */
export const untilChecksPass = async (
  box: Pick<Sandbox, "exec">,
  checks: readonly Check[],
  maxFixes: number,
  signal: AbortSignal,
  fix: (failure: string, attempt: number) => Promise<void>
) => {
  for (let fixes = 0; ; fixes++) {
    const results = await runChecks(box, checks, signal)
    const failed = results.filter(({ exitCode }) => exitCode !== 0)
    if (failed.length === 0) return
    if (fixes === maxFixes) {
      throw new TicketFailure(
        `${checkNames(failed)} after ${maxFixes} fix attempts.`
      )
    }
    await fix(failureLog(failed), fixes + 1)
  }
}
