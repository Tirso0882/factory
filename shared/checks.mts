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
        `${failedChecksSentence(failed, { still: true })} after ${maxFixes} fix attempts.`
      )
    }
    await fix(failureLog(failed), fixes + 1)
  }
}
