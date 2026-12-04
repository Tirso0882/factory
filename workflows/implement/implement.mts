// The implementer builds the ticket on its branch, or fixes a failed check.
// `untilSandboxChecksPass` is the fix loop for the checks the host runs in
// the sandbox and the checks the branch weakens, `untilCiPasses` the one for
// any branch the host has pushed.

import { join } from "node:path"
import type { Sandbox } from "@ai-hero/sandcastle"
import {
  DONE_OR_BLOCKED,
  DONE_OR_BLOCKED_PROMPT,
} from "../../shared/answers.mts"
import { untilChecksPass } from "../../shared/checks.mts"
import { waitForChecks } from "../../shared/ci.mts"
import { agentFor } from "../../shared/agents.mts"
import type { ResolvedFactory } from "../../shared/factory.mts"
import { sessionLogging } from "../../shared/usage.mts"
import { TicketFailure } from "../../shared/failures.mts"
import { git, push } from "../../shared/host.mts"
import { runWithExtraction } from "../../shared/run-with-extraction.mts"
import { type Ticket, ticketArgs } from "../../shared/tickets.mts"

export const NO_FAILURE = "None: this is the first attempt."

export const implement = async (
  factory: ResolvedFactory,
  box: Pick<Sandbox, "run" | "exec">,
  ticket: Ticket,
  failure: string,
  maxIterations: number,
  signal: AbortSignal
) => {
  const label = `#${ticket.number}`
  const name = `implementer ${label}`
  const { output } = await runWithExtraction(box, {
    role: "the implementer",
    name,
    agent: agentFor(factory, "implementer"),
    promptFile: join(import.meta.dirname, "prompt.md"),
    promptArgs: {
      ...ticketArgs(factory.names, ticket),
      FAILURE: failure,
      ...factory.prompts.implement,
    },
    maxIterations,
    idleTimeoutSeconds: 1800,
    logging: sessionLogging(
      factory.logDir,
      ticket.branch,
      name,
      label,
      "implementer"
    ),
    retries: factory.retries,
    signal,
    output: DONE_OR_BLOCKED,
    extractionPrompt: DONE_OR_BLOCKED_PROMPT,
  })
  if (output.status === "blocked") {
    throw new TicketFailure(`The implementer stopped: ${output.reason}`)
  }
}

/**
 * Run every check in the ticket's sandbox, and scan the branch for a check it
 * weakens. On a failure or a finding the implementer gets them, up to
 * `limits.maxCheckFixes` times. The findings that survive, for the pull
 * request to list, and the last run's results, for its evidence.
 */
export const untilSandboxChecksPass = async (
  factory: ResolvedFactory,
  box: Pick<Sandbox, "run" | "exec">,
  ticket: Ticket,
  signal: AbortSignal
) => {
  const { maxCheckFixes, ciFixIterations } = factory.limits
  return untilChecksPass(
    box,
    factory.checks,
    maxCheckFixes,
    signal,
    () =>
      git(
        // Paths as they are, not quoted, so the scan reads their names.
        "-c",
        "core.quotePath=false",
        "diff",
        "--find-renames",
        "--no-color",
        "--no-ext-diff",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        `${factory.names.baseRef}...${ticket.branch}`
      ),
    async (failure, attempt) => {
      console.log(
        `  #${ticket.number}: the checks failed or the branch weakens one. Fix attempt ${attempt}/${maxCheckFixes}.`
      )
      const sha = git("rev-parse", ticket.branch)
      await implement(
        factory,
        box,
        ticket,
        `The host ran the checks in this sandbox after the last session, and scanned the branch for a check it weakens.\n\n${failure}`,
        ciFixIterations,
        signal
      )
      return git("rev-parse", ticket.branch) !== sha
    }
  )
}

/**
 * Wait for CI on the branch's pushed head. On a failure the implementer gets
 * the log, up to `limits.maxCiFixes` times, and the host pushes each fix.
 */
export const untilCiPasses = async (
  factory: ResolvedFactory,
  box: Pick<Sandbox, "run" | "exec">,
  ticket: Ticket,
  signal: AbortSignal
) => {
  const { maxCiFixes, ciFixIterations } = factory.limits
  for (let fixes = 0; ; fixes++) {
    const sha = git("rev-parse", ticket.branch)
    const ci = await waitForChecks(factory.timeouts, sha, signal)
    if (ci.passed) return
    if (fixes === maxCiFixes) {
      throw new TicketFailure(
        `CI still fails after ${maxCiFixes} fix attempts.`
      )
    }
    console.log(
      `  #${ticket.number}: CI failed. Fix attempt ${fixes + 1}/${maxCiFixes}.`
    )
    await implement(
      factory,
      box,
      ticket,
      `CI failed on the pushed branch.\n\n${ci.log}`,
      ciFixIterations,
      signal
    )
    if (git("rev-parse", ticket.branch) === sha) {
      throw new TicketFailure(
        "CI failed, and the implementer committed no fix."
      )
    }
    push(ticket.branch, sha)
  }
}
