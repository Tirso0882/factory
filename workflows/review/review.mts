// The reviewer checks the branch against the issue and the coding standards,
// and fixes what it finds.

import { join } from "node:path"
import type { Sandbox } from "@ai-hero/sandcastle"
import { REVIEW_PROMPT, REVIEW_REPORT } from "../../shared/answers.mts"
import { agentFor } from "../../shared/agents.mts"
import type { ResolvedFactory } from "../../shared/factory.mts"
import { sessionLogging } from "../../shared/usage.mts"
import { runWithExtraction } from "../../shared/run-with-extraction.mts"
import { type Ticket, ticketArgs } from "../../shared/tickets.mts"

/**
 * The reviewer's report, and its session, which ends on the report, for the
 * host to resume and ask for the pull request.
 */
export const review = async (
  factory: ResolvedFactory,
  box: Pick<Sandbox, "run" | "exec">,
  ticket: Ticket,
  signal: AbortSignal
) => {
  const label = `#${ticket.number}`
  const name = `reviewer ${label}`
  const { output: report, session } = await runWithExtraction(box, {
    role: "the reviewer",
    name,
    agent: agentFor(factory, "reviewer"),
    promptFile: join(import.meta.dirname, "prompt.md"),
    promptArgs: {
      ...ticketArgs(factory.names, ticket),
      ...factory.prompts.review,
    },
    maxIterations: 1,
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
    output: REVIEW_REPORT,
    extractionPrompt: REVIEW_PROMPT,
  })
  if (!session) {
    throw new Error(`${name} left no session to write the pull request in.`)
  }
  return { report, session }
}
