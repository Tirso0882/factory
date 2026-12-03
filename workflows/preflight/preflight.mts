// One tiny call through a sandbox proves the agent's token (from
// `~/.config/factory/.env` or `.factory/.env`) before any ticket depends on it.

import * as sandcastle from "@ai-hero/sandcastle"
import { sandbox } from "../../environment.mts"
import { agentFor } from "../../shared/agents.mts"
import type { ResolvedFactory } from "../../shared/factory.mts"
import { sessionLogging } from "../../shared/usage.mts"
import { isAuthFailure, isLimitReached } from "../../shared/failures.mts"
import { deleteBranch } from "../../shared/host.mts"

export const preflight = async (
  factory: ResolvedFactory,
  signal: AbortSignal
) => {
  const { names } = factory
  deleteBranch(names.preflightBranch)
  try {
    await sandcastle.run({
      name: "preflight",
      agent: agentFor(factory, "preflight"),
      sandbox: sandbox(factory, 0),
      branchStrategy: {
        type: "branch",
        branch: names.preflightBranch,
        baseBranch: names.baseRef,
      },
      prompt: "Reply with the single word OK and do nothing else.",
      maxIterations: 1,
      completionSignal: "OK",
      logging: sessionLogging(
        factory.logDir,
        names.preflightBranch,
        "preflight",
        "run",
        "preflight"
      ),
      signal,
    })
  } catch (error) {
    const { user, project } = factory.agentEnv.files
    throw new Error(
      isAuthFailure(error)
        ? `The agent can't log in: renew CLAUDE_CODE_OAUTH_TOKEN with \`claude setup-token\`, in ${user} or in ${project}, which wins.`
        : isLimitReached(error)
          ? "The agent hit the subscription's usage limit: run the factory again once it resets."
          : "The preflight agent run failed.",
      { cause: error }
    )
  } finally {
    deleteBranch(names.preflightBranch)
  }
}
