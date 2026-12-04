// The agent for each role, from the resolved settings, and what becomes of a
// session that stops at one of its role's caps.

import * as sandcastle from "@ai-hero/sandcastle"
import type { AgentProvider } from "@ai-hero/sandcastle"
import {
  type Env,
  type ResolvedFactory,
  type Role,
  type SessionCap,
  sandboxEnv,
} from "./factory.mts"
import { TicketFailure } from "./failures.mts"

/** A session stopped at a cap its role has. A person reads which one. */
export class CapReached extends TicketFailure {}

// The `result` line's subtype for each cap, as Claude Code ends a session
// that reaches it.
const CAP_SUBTYPES: Readonly<Record<string, SessionCap>> = {
  error_max_turns: "maxTurns",
  error_max_budget_usd: "maxBudgetUsd",
}

const CAP_WORDS: Readonly<Record<SessionCap, string>> = {
  maxTurns: "turn",
  maxBudgetUsd: "spend",
}

/** The cap a stream-json line says the session stopped at, if it says. */
const capIn = (line: string): SessionCap | undefined => {
  if (!line.startsWith("{")) return undefined
  try {
    const obj: unknown = JSON.parse(line)
    if (typeof obj !== "object" || obj === null) return undefined
    const { type, subtype } = obj as Record<string, unknown>
    return type === "result" && typeof subtype === "string"
      ? CAP_SUBTYPES[subtype]
      : undefined
  } catch {
    return undefined
  }
}

// The tools Claude Code would give an agent that no role uses. A denied tool
// can't be called, and its definition stays out of the session's context.
// Deny rules hold in every permission mode, and Claude Code merges them from
// every settings layer, so a project's own `.claude/settings.json` can't
// allow one back. They aren't config: no setting reaches them.
const DENIED_TO_EVERY_ROLE = ["WebFetch", "WebSearch", "NotebookEdit"]

// The planner only reads: it picks tickets and edits no file.
const ALSO_DENIED_TO: Readonly<Partial<Record<Role, readonly string[]>>> = {
  planner: ["Edit", "Write"],
}

// Claude Code keeps up to 30,000 characters of a command's output, and every
// later turn of the session carries them. A project's `env`, or the agent's
// env files, can set another value. Sandcastle refuses a key both the agent
// and the sandbox set, so the agent then leaves it to the sandbox. The
// project's `env` is read at slot 0: a project sets it for every slot or none.
const OUTPUT_LENGTH = "BASH_MAX_OUTPUT_LENGTH"

/** The output length every agent keeps unless its sandbox sets one. */
const outputLength = (factory: ResolvedFactory): Env =>
  OUTPUT_LENGTH in sandboxEnv(factory, 0) ? {} : { [OUTPUT_LENGTH]: "12000" }

// Why each agent's session stopped, once one stops at a cap.
const capsReached = new WeakMap<AgentProvider, () => string | undefined>()

/** The agent that plays `role`, with the model, effort and session caps the
 *  settings give it, its subagents on the settings' subagent model, a cap
 *  on the command output it keeps, denied the tools its role doesn't use. */
export const agentFor = (factory: ResolvedFactory, role: Role) => {
  const { model, effort } = factory.models[role]
  const caps = {
    maxTurns: factory.limits.maxTurns[role],
    maxBudgetUsd: factory.limits.maxBudgetUsd[role],
  }
  const provider = sandcastle.claudeCode(model, {
    effort,
    env: {
      ...outputLength(factory),
      CLAUDE_CODE_SUBAGENT_MODEL: factory.models.subagent,
    },
    ...(caps.maxTurns === undefined ? {} : { maxTurns: caps.maxTurns }),
    ...(caps.maxBudgetUsd === undefined
      ? {}
      : { maxBudgetUsd: caps.maxBudgetUsd }),
    config: {
      permissions: {
        deny: [...DENIED_TO_EVERY_ROLE, ...(ALSO_DENIED_TO[role] ?? [])],
      },
    },
  })
  let reached: string | undefined
  const agent: typeof provider = {
    ...provider,
    // Claude Code's result line at a cap carries no text Sandcastle reads as
    // an error, so a capped session could pass for a finished one. Reported
    // as an error, it fails the run whatever Claude Code's exit code.
    parseStreamLine: (line) => {
      const cap = capIn(line)
      if (cap === undefined) return provider.parseStreamLine(line)
      reached = `A session stopped at its ${CAP_WORDS[cap]} cap: limits.${cap}.${role} is ${caps[cap]}.`
      return [
        ...provider.parseStreamLine(line),
        { type: "error", message: reached },
      ]
    },
  }
  capsReached.set(agent, () => reached)
  return agent
}

/**
 * Run `agent`'s session. A session that stopped at one of its role's caps
 * fails with a `CapReached` that names the cap, however the run failed.
 */
export const failAtCap = async <T,>(
  agent: AgentProvider,
  run: () => Promise<T>
): Promise<T> => {
  try {
    return await run()
  } catch (error) {
    const reason = capsReached.get(agent)?.()
    throw reason === undefined
      ? error
      : new CapReached(reason, { cause: error })
  }
}
