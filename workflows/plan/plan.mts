// Phase 1: the planner picks the tickets that can be built side by side now,
// and sends back those the factory can't verify or decide.

import { join } from "node:path"
import * as sandcastle from "@ai-hero/sandcastle"
import { z } from "zod"
import { sandbox } from "../../environment.mts"
import { agentFor, failAtCap } from "../../shared/agents.mts"
import type { ResolvedFactory, ResolvedNames } from "../../shared/factory.mts"
import { sessionLogging } from "../../shared/usage.mts"
import { withRetry } from "../../shared/failures.mts"
import { openFactoryPullRequests, sendBack } from "../../shared/github.mts"
import type { Ticket } from "../../shared/tickets.mts"
import { deleteBranch } from "../../shared/host.mts"

/** What the planner answers in its `<plan>` tags. */
export const planSchema = z.object({
  issues: z.array(z.object({ number: z.number().int() })),
  // A plan from before tickets could be sent back still reads.
  sendBack: z
    .array(
      z.object({
        number: z.number().int(),
        // Blank space alone would post an empty reason on the issue.
        reason: z.string().trim().min(1),
      })
    )
    .default([]),
})

export type Plan = z.infer<typeof planSchema>

/**
 * Send back the tickets the plan sends back, and return those it chose to
 * build. A ticket the plan both chooses and sends back isn't built, and an
 * issue that isn't one of `tickets` is left alone.
 */
export const followPlan = (
  names: ResolvedNames,
  tickets: readonly Ticket[],
  { issues, sendBack: sentBack }: Plan
) => {
  const reasons = new Map(sentBack.map((s) => [s.number, s.reason]))
  for (const ticket of tickets) {
    const reason = reasons.get(ticket.number)
    if (reason === undefined) continue
    console.log(
      `  #${ticket.number}: sent back, ${names.needsInfoLabel}: ${reason}`
    )
    sendBack(names, ticket, reason)
  }
  const chosen = new Set(issues.map((i) => i.number))
  return tickets.filter((t) => chosen.has(t.number) && !reasons.has(t.number))
}

/** The tickets that can be built side by side now. The planner's other
 *  tickets wait, or go back to their author. */
export const plan = async (
  factory: ResolvedFactory,
  tickets: Ticket[],
  signal: AbortSignal
) => {
  const { names } = factory
  const inFlight = openFactoryPullRequests(names)
  // The planner only reads, but it still gets its own worktree on origin/main
  // so it never sees your checkout.
  deleteBranch(names.plannerBranch)
  try {
    const agent = agentFor(factory, "planner")
    const result = await withRetry("planner", factory.retries, signal, () =>
      failAtCap(agent, () =>
        sandcastle.run({
          name: "planner",
          agent,
          sandbox: sandbox(factory, 0),
          branchStrategy: {
            type: "branch",
            branch: names.plannerBranch,
            baseBranch: names.baseRef,
          },
          promptFile: join(import.meta.dirname, "prompt.md"),
          promptArgs: {
            ...factory.prompts.plan,
            BASE_REF: names.baseRef,
            ISSUES: tickets.map((t) => t.text).join("\n\n---\n\n"),
            IN_FLIGHT:
              inFlight.length === 0
                ? "None."
                : inFlight
                    .map((pr) => `- ${pr.headRefName}: ${pr.title}`)
                    .join("\n"),
          },
          maxIterations: 1, // structured output requires a single iteration
          idleTimeoutSeconds: 1800,
          logging: sessionLogging(
            factory.logDir,
            names.plannerBranch,
            "planner",
            "run",
            "planner"
          ),
          signal,
          output: sandcastle.Output.object({
            tag: "plan",
            schema: planSchema,
            maxRetries: 2,
          }),
        })
      )
    )
    return followPlan(names, tickets, result.output)
  } finally {
    deleteBranch(names.plannerBranch)
  }
}
