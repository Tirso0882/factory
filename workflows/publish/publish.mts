// The reviewer writes the pull request, in its own session: it already holds
// the issue, the diff and its report. The host pushes the branch and opens it.

import { join } from "node:path"
import type { Sandbox } from "@ai-hero/sandcastle"
import {
  PULL_REQUEST_DRAFT,
  PULL_REQUEST_PROMPT,
  type ReviewReport,
  finishPullRequest,
} from "../../shared/answers.mts"
import { agentFor } from "../../shared/agents.mts"
import {
  type CheckResult,
  checkResultsText,
  passedChecks,
} from "../../shared/checks.mts"
import type { DiffSize } from "../../shared/diff-size.mts"
import type { ResolvedFactory } from "../../shared/factory.mts"
import { sessionLogging } from "../../shared/usage.mts"
import { runWithExtraction } from "../../shared/run-with-extraction.mts"
import { type Ticket, ticketArgs } from "../../shared/tickets.mts"
import { REPO, host, onHost, push } from "../../shared/host.mts"
import type { Finding } from "../../shared/weakened-checks.mts"

/**
 * The reviewer's title and body for the pull request: the host resumes
 * `reviewerSession` and asks for them, with `results`, the checks the host
 * ran on the branch as it ships, for its evidence.
 */
export const writePullRequest = async (
  factory: ResolvedFactory,
  box: Pick<Sandbox, "run" | "exec">,
  ticket: Ticket,
  reviewerSession: string,
  results: readonly CheckResult[],
  signal: AbortSignal
) => {
  const label = `#${ticket.number}`
  const name = `reviewer ${label} (pull request)`
  const { output } = await runWithExtraction(box, {
    role: "the reviewer",
    name,
    agent: agentFor(factory, "reviewer"),
    promptFile: join(import.meta.dirname, "prompt.md"),
    promptArgs: {
      ...ticketArgs(factory.names, ticket),
      ...factory.prompts.publish,
      CHECK_RESULTS: checkResultsText(results),
    },
    resumeSession: reviewerSession,
    idleTimeoutSeconds: 1800,
    logging: sessionLogging(
      factory.logDir,
      ticket.branch,
      name,
      label,
      "reviewer"
    ),
    retries: factory.retries,
    signal,
    output: PULL_REQUEST_DRAFT,
    extractionPrompt: PULL_REQUEST_PROMPT,
  })
  return output
}

/**
 * Write, push and open the pull request; its URL. `onGitHub` is the commit the
 * branch was at on GitHub when the run started ("" for none). `findings` are
 * the weakened checks the fix attempts left, for the pull request to list.
 * `largeDiff`, the branch's size when it's past `limits.largeDiffLines`,
 * opens the pull request's body. A check that passed in `results` is no
 * "Not verified" item, whatever an agent says. `unfixed`, the findings the
 * reviewer's report left unfixed, go in its section for a person.
 */
export const publish = async (
  factory: ResolvedFactory,
  box: Pick<Sandbox, "run" | "exec">,
  ticket: Ticket,
  reviewerSession: string,
  results: readonly CheckResult[],
  onGitHub: string,
  findings: readonly Finding[],
  largeDiff: DiffSize | undefined,
  unfixed: ReviewReport["unfixed"],
  signal: AbortSignal
) => {
  const label = `#${ticket.number}`
  const draft = await writePullRequest(
    factory,
    box,
    ticket,
    reviewerSession,
    results,
    signal
  )
  const { title, body, titleIsConventional } = finishPullRequest(
    ticket.number,
    draft,
    findings,
    largeDiff,
    passedChecks(factory.checks, results),
    unfixed
  )
  if (!titleIsConventional) {
    console.warn(
      `  ${label}: the PR title isn't a conventional commit: ${title}`
    )
  }

  push(ticket.branch, onGitHub)
  const pullRequest = onHost("Opening the pull request", () =>
    host(
      "gh",
      [
        "pr",
        "create",
        "--repo",
        REPO,
        "--base",
        factory.names.baseBranch,
        "--head",
        ticket.branch,
        "--title",
        title,
        "--label",
        factory.names.prLabel,
        "--body-file",
        "-",
      ],
      body
    )
  )
  console.log(`  ${label}: opened ${pullRequest}`)
  return pullRequest
}
