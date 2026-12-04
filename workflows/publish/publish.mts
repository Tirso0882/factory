// The PR writer drafts the pull request. The host pushes the branch and opens
// it.

import { join } from "node:path"
import type { Sandbox } from "@ai-hero/sandcastle"
import {
  PULL_REQUEST_DRAFT,
  PULL_REQUEST_PROMPT,
  finishPullRequest,
} from "../../shared/answers.mts"
import { agentFor } from "../../shared/agents.mts"
import type { ResolvedFactory } from "../../shared/factory.mts"
import { sessionLogging } from "../../shared/usage.mts"
import { runWithExtraction } from "../../shared/run-with-extraction.mts"
import { type Ticket, ticketArgs } from "../../shared/tickets.mts"
import { REPO, host, onHost, push } from "../../shared/host.mts"
import type { Finding } from "../../shared/weakened-checks.mts"

/**
 * Write, push and open the pull request; its URL. `onGitHub` is the commit the
 * branch was at on GitHub when the run started ("" for none). `findings` are
 * the weakened checks the fix attempts left, for the pull request to list.
 */
export const publish = async (
  factory: ResolvedFactory,
  box: Pick<Sandbox, "run">,
  ticket: Ticket,
  review: string,
  onGitHub: string,
  findings: readonly Finding[],
  signal: AbortSignal
) => {
  const label = `#${ticket.number}`
  const name = `PR writer ${label}`
  const { output: draft } = await runWithExtraction(box, {
    role: "the PR writer",
    name,
    agent: agentFor(factory, "prWriter"),
    promptFile: join(import.meta.dirname, "prompt.md"),
    promptArgs: {
      ...ticketArgs(factory.names, ticket),
      ...factory.prompts.publish,
      REVIEW: review,
    },
    maxIterations: 1,
    idleTimeoutSeconds: 1800,
    logging: sessionLogging(
      factory.logDir,
      ticket.branch,
      name,
      label,
      "prWriter"
    ),
    retries: factory.retries,
    signal,
    output: PULL_REQUEST_DRAFT,
    extractionPrompt: PULL_REQUEST_PROMPT,
  })
  const { title, body, titleIsConventional } = finishPullRequest(
    ticket.number,
    draft,
    findings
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
