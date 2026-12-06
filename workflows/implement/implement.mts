// The implementer builds the ticket on its branch, or fixes a failed check.
// `untilSandboxChecksPass` is the fix loop for the checks the host runs in
// the sandbox, `untilCiPasses` the one for any branch the host has pushed.
// Both scan the branch for a check it weakens.

import { join } from "node:path"
import type { Sandbox } from "@ai-hero/sandcastle"
import {
  DONE_OR_BLOCKED,
  DONE_OR_BLOCKED_PROMPT,
  type ReviewReport,
  listFindings,
  noteCiPassed,
} from "../../shared/answers.mts"
import {
  untilCiPasses as untilCiAndScanPass,
  untilChecksPass,
} from "../../shared/checks.mts"
import {
  type AutoMergeOutcome,
  autoMergeFor,
} from "../../shared/auto-merge.mts"
import { type PassedCheck, waitForChecks } from "../../shared/ci.mts"
import type { DiffSize } from "../../shared/diff-size.mts"
import { agentFor } from "../../shared/agents.mts"
import type { ResolvedFactory } from "../../shared/factory.mts"
import { sessionLogging } from "../../shared/usage.mts"
import { TicketFailure } from "../../shared/failures.mts"
import { REPO, ghJson, git, host, push } from "../../shared/host.mts"
import { runWithExtraction } from "../../shared/run-with-extraction.mts"
import { type Ticket, ticketArgs } from "../../shared/tickets.mts"
import type { Finding } from "../../shared/weakened-checks.mts"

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

/** What `head`, the branch or a commit on it, adds to the base, for the scan. */
export const branchDiff = (factory: ResolvedFactory, head: string) =>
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
    `${factory.names.baseRef}...${head}`
  )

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
    () => branchDiff(factory, ticket.branch),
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
 * Wait for CI on the branch's pushed head, and scan the branch for a check it
 * weakens beyond the `known` ones. On a failure or a new finding the
 * implementer gets them, up to `limits.maxCiFixes` times, and the host pushes
 * each fix. Then pull request `pullRequest` lists the branch's findings, and
 * notes the commit CI passed on and its checks. With `gates`, the reviewer's
 * report and the branch's size from a ticket's run, it turns on auto-merge
 * when the project's `autoMerge` asks for it and every gate holds; a pull
 * request sent back through a review has none, and stays a person's call.
 */
export const untilCiPasses = async (
  factory: ResolvedFactory,
  box: Pick<Sandbox, "run" | "exec">,
  ticket: Ticket,
  pullRequest: string,
  known: readonly Finding[],
  signal: AbortSignal,
  gates?: { report: ReviewReport; largeDiff: DiffSize | undefined }
): Promise<AutoMergeOutcome> => {
  const { maxCiFixes, ciFixIterations } = factory.limits
  // The commit CI last passed on, and its checks, for the pull request.
  let passed: { sha: string; checks: PassedCheck[] } | undefined
  const findings = await untilCiAndScanPass(
    maxCiFixes,
    known,
    async () => {
      const sha = git("rev-parse", ticket.branch)
      const result = await waitForChecks(factory.timeouts, sha, signal)
      passed = result.passed ? { sha, checks: result.checks } : undefined
      return result
    },
    () => branchDiff(factory, ticket.branch),
    async (failure, attempt) => {
      console.log(
        `  #${ticket.number}: CI failed or the branch weakens a check. Fix attempt ${attempt}/${maxCiFixes}.`
      )
      const sha = git("rev-parse", ticket.branch)
      await implement(factory, box, ticket, failure, ciFixIterations, signal)
      if (git("rev-parse", ticket.branch) === sha) return false
      push(ticket.branch, sha)
      return true
    }
  )
  // The list and the note only inform a person: CI passed, so a failure to
  // edit them doesn't fail the ticket, but it leaves the pull request for a
  // person. The body is read right before the edit, so a person's edits to it
  // survive.
  const label = `#${ticket.number}`
  const autoMerge = factory.autoMerge
  let outcome: AutoMergeOutcome =
    autoMerge && gates
      ? { status: "held", gate: "couldn't read its body" }
      : { status: "off" }
  try {
    const { body } = ghJson<{ body: string }>(
      "pr",
      "view",
      pullRequest,
      "--repo",
      REPO,
      "--json",
      "body"
    )
    let listed = listFindings(body, ticket.number, findings)
    if (passed) {
      listed = noteCiPassed(listed, ticket.number, passed.sha, passed.checks)
    }
    const step = autoMergeFor(autoMerge, pullRequest, {
      issue: ticket.number,
      report: gates?.report,
      body: listed,
      checks: passed?.checks ?? [],
      findings,
      largeDiff: gates?.largeDiff,
    })
    if (step.status !== "merge") outcome = step
    else {
      try {
        host("gh", [...step.command, "--repo", REPO])
        listed = step.body
        outcome = { status: "on", method: step.method }
      } catch (error) {
        outcome = {
          status: "held",
          gate: `couldn't turn on auto-merge: ${String(error).split("\n")[0]}`,
        }
      }
    }
    if (listed !== body.trim()) {
      host(
        "gh",
        ["pr", "edit", pullRequest, "--repo", REPO, "--body-file", "-"],
        listed
      )
    }
  } catch (error) {
    console.warn(
      `  ${label}: couldn't update ${pullRequest}'s body: ${String(error).split("\n")[0]}`
    )
  }
  return outcome
}
