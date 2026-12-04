// Resuming an agent's session after API trouble (#66).
//
// A retry that starts a fresh session has the agent read everything again.
// Claude Code can resume the failed session instead, but Sandcastle only
// resumes a session it finds on the host, and it copies one there only when
// the run ends normally. So the host notes each session the agent starts and,
// once a run fails, copies the failed one out of the still-open sandbox.

import { mkdir, realpath, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import {
  type AgentProvider,
  type Sandbox,
  type SandboxRunOptions,
  transferClaudeSession,
} from "@ai-hero/sandcastle"
import { failAtCap } from "./agents.mts"
import type { Retries } from "./factory.mts"
import { withRetry } from "./failures.mts"
import { readTranscript } from "./transcripts.mts"

/** What a resumed session is told, in place of its task. */
export const CARRY_ON_PROMPT =
  "The model API failed partway through, and your session was interrupted. Carry on with your task from where you stopped."

/** `agent`, noting each session it starts: one per iteration. */
const watchSessions = (agent: AgentProvider) => {
  let started: string[] = []
  const watched: AgentProvider = {
    ...agent,
    parseStreamLine: (line) => {
      const events = agent.parseStreamLine(line)
      for (const event of events) {
        if (event.type === "session_id") started.push(event.sessionId)
      }
      return events
    },
  }
  return {
    agent: watched,
    /** The sessions started since the last call, in order. */
    take: () => {
      const sessions = started
      started = []
      return sessions
    },
  }
}

/**
 * Copy session `id` from `box` to where Sandcastle looks for a session to
 * resume: its host store, keyed on the directory the factory runs in, as
 * `createSandbox` keys it. False when it can't, for a fresh start instead.
 */
const bringSessionHome = async (
  box: Pick<Sandbox, "exec">,
  agent: AgentProvider,
  id: string
) => {
  try {
    const host = await realpath(process.cwd())
    const file = agent.sessionStorage?.hostSessionFilePath(host, id)
    if (file === undefined) return false
    const sandbox = (await box.exec("pwd")).stdout.trim()
    const transcript = await readTranscript(box, id)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, transferClaudeSession(transcript, sandbox, host))
    return true
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.warn(
      `  Session ${id} can't be resumed, so the retry starts over. ${reason}`
    )
    return false
  }
}

/**
 * Run the agent on `box`, retrying API trouble. A retry resumes the failed
 * session for the iteration it was in, then runs the iterations left fresh,
 * as they would have run. A failed session that can't be resumed starts the
 * run over, as a retry always did.
 */
export const runResuming = (
  box: Pick<Sandbox, "run" | "exec">,
  options: SandboxRunOptions,
  label: string,
  retries: Retries,
  signal: AbortSignal
) => {
  const { agent } = options
  const iterations = options.maxIterations ?? 1
  const sessions = watchSessions(agent)
  // The iterations that finished before the try that is running, so a try
  // that resumes runs only what is left. A resumed iteration counts once it
  // ends; a failed try counts the iterations before the one it failed in;
  // a try that starts over counts none.
  let finished = 0
  const run = (runOptions: SandboxRunOptions) => {
    sessions.take()
    return failAtCap(agent, () =>
      box.run({ ...runOptions, agent: sessions.agent })
    )
  }
  return withRetry(
    label,
    retries,
    signal,
    async (resume) => {
      if (resume !== undefined) {
        const resumed = await run({
          ...options,
          prompt: CARRY_ON_PROMPT,
          promptFile: undefined,
          promptArgs: undefined,
          resumeSession: resume,
          maxIterations: 1,
        })
        finished += 1
        if (resumed.completionSignal !== undefined || finished >= iterations) {
          return resumed
        }
        const rest = await run({
          ...options,
          maxIterations: iterations - finished,
        })
        // One try, in two runs: the result holds both.
        return {
          ...rest,
          iterations: [...resumed.iterations, ...rest.iterations],
          stdout: resumed.stdout + rest.stdout,
          commits: [...resumed.commits, ...rest.commits],
        }
      }
      return run({ ...options, maxIterations: iterations - finished })
    },
    async () => {
      const started = sessions.take()
      const failed = started.at(-1)
      if (
        failed !== undefined &&
        (await bringSessionHome(box, agent, failed))
      ) {
        finished += started.length - 1
        return failed
      }
      finished = 0
      return undefined
    }
  )
}
