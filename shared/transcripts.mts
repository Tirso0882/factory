// Keeping the transcript of a session that was killed (#55).
//
// Sandcastle copies a session's transcript to the host when its run ends
// normally. A run that is aborted, times out or throws leaves none, and the
// sandbox's private home goes with the sandbox. So before a failed ticket's
// sandbox closes, each session that never sent its `result` line, or sent
// one that reports an error, is copied from that home into the logs. A session the host resumes after API trouble
// is read from the same place.

import { mkdirSync, writeFileSync } from "node:fs"
import { basename, dirname } from "node:path"
import type { Sandbox } from "@ai-hero/sandcastle"
import { transcriptFile } from "./factory.mts"
import { shellQuote } from "./setup.mts"
import type { SessionUsage } from "./usage.mts"

/** Lists session `id`'s transcript and its subagents' in Claude Code's
 *  projects folder in the sandbox's home, where Sandcastle's own capture
 *  finds them. */
const listTranscripts = (id: string) =>
  `find "$HOME/.claude/projects" -type f \\( -name ${shellQuote(`${id}.jsonl`)} -o -path ${shellQuote(`*/${id}/subagents/agent-*.jsonl`)} \\) 2>/dev/null`

/** What `command` printed, or an error with what it said instead. */
const output = async (box: Pick<Sandbox, "exec">, command: string) => {
  const ran = await box.exec(command)
  if (ran.exitCode !== 0) throw new Error(ran.stderr.trim())
  return ran.stdout
}

/**
 * The files of session `id` in `box`: its own transcript, and with it its
 * subagents'. An error when it has no transcript.
 */
const findTranscripts = async (box: Pick<Sandbox, "exec">, id: string) => {
  // `find` fails when the agent never wrote a session: then there's none.
  const found = (await box.exec(listTranscripts(id))).stdout
    .split("\n")
    .filter((line) => line !== "")
  const own = found.find((file) => basename(file) === `${id}.jsonl`)
  if (own === undefined) {
    throw new Error(`There's no transcript for it in the sandbox's home.`)
  }
  return { own, all: found }
}

/** Session `id`'s own transcript in `box`, for the host to resume it. */
export const readTranscript = async (
  box: Pick<Sandbox, "exec">,
  id: string
) => {
  const { own } = await findTranscripts(box, id)
  return output(box, `cat ${shellQuote(own)}`)
}

/** Copy session `id`'s transcript and its subagents' out of `box`. */
const keepSession = async (
  box: Pick<Sandbox, "exec">,
  { id, role }: { id: string; role: SessionUsage["role"] },
  logDir: string,
  branch: string
) => {
  const { all } = await findTranscripts(box, id)
  for (const file of all) {
    const name = basename(file, ".jsonl")
    const path = transcriptFile(
      logDir,
      branch,
      role,
      id,
      name === id ? undefined : name
    )
    const text = await output(box, `cat ${shellQuote(file)}`)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    console.warn(`  Kept the ${role}'s transcript in ${path}.`)
  }
}

/**
 * Copy the transcripts of the `sessions` that ended without a result line, or
 * with one that reports an error, with their subagents', out of `box` into
 * `logDir`. A session that ended normally is Sandcastle's to capture; one that
 * ended in an error, such as the subscription's limit, exits non-zero and
 * Sandcastle keeps nothing. A copy that fails is logged, never
 * thrown: the error that stopped the run is the one that matters.
 */
export const keepTranscripts = async (
  box: Pick<Sandbox, "exec">,
  sessions: readonly SessionUsage[],
  logDir: string,
  branch: string
) => {
  for (const { id, role, costUsd, failed } of sessions) {
    if (id === undefined || (costUsd !== undefined && !failed)) continue
    try {
      await keepSession(box, { id, role }, logDir, branch)
    } catch (error) {
      console.error(
        `  Couldn't keep the transcript of the ${role}'s session ${id}:`,
        error
      )
    }
  }
}
