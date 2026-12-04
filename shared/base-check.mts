// The host runs the checks on the base branch before the run's first ticket.
// A check that fails there fails on every ticket's branch too, and each
// ticket's agent would pay to find that out, so the run stops instead.

import type { Sandbox } from "@ai-hero/sandcastle"
import { checkResultsText, failedChecksSentence, runChecks } from "./checks.mts"
import type { Check } from "./factory.mts"
import { type SetupStep, runSetupSteps } from "./setup.mts"

/** What `baseCheck` runs: a sandbox on the base branch, opened by `open`,
 *  the project's setup steps and its checks. */
export type BaseCheckRun = {
  open: () => Promise<Pick<Sandbox, "exec"> & AsyncDisposable>
  setup: readonly SetupStep[]
  checks: readonly Check[]
}

/**
 * A check of the base branch at commit `sha`, which throws, naming each
 * failed check with the end of its output, if any fails. A pass holds for
 * the rest of the run while the base stays at that commit.
 */
export const baseCheck = ({ open, setup, checks }: BaseCheckRun) => {
  let passed: string | undefined
  return async (sha: string, signal: AbortSignal) => {
    if (sha === passed || checks.length === 0) return
    await using box = await open()
    await runSetupSteps(box, setup, signal)
    const failed = (await runChecks(box, checks, signal)).filter(
      ({ exitCode }) => exitCode !== 0
    )
    if (failed.length === 0) {
      passed = sha
      return
    }
    throw new Error(
      [
        `${failedChecksSentence(failed)} on the base branch at ${sha.slice(0, 7)}, so no ticket starts. Fix it there, then run the factory again.`,
        checkResultsText(failed),
      ].join("\n\n")
    )
  }
}
