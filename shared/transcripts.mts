// Keeping the transcript of a session that was killed (#55).
//
// Sandcastle copies a session's transcript to the host when its run ends
// normally. A run that is aborted, times out or throws leaves none, and the
// sandbox's private home goes with the sandbox. So before a failed ticket's
// sandbox closes, each session that never sent its `result` line is copied
// from that home into the logs.

import { mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import type { Sandbox } from "@ai-hero/sandcastle"
import { transcriptFile } from "./factory.mts"
import { shellQuote } from "./setup.mts"
import type { SessionUsage } from "./usage.mts"

/** Prints the session's transcript from Claude Code's projects folder in
 *  the sandbox's home, and fails when there is none. */
const printTranscript = (id: string) =>
  [
    `f=$(find "$HOME/.claude/projects" -name ${shellQuote(`${id}.jsonl`)} -type f 2>/dev/null | head -n 1)`,
    `[ -n "$f" ] || { echo "no transcript for session ${id} in the sandbox's home" >&2; exit 1; }`,
    `cat "$f"`,
  ].join("\n")

/**
 * Copy the transcripts of the `sessions` that ended without a result line out
 * of `box` into `logDir`. A session that ended normally is Sandcastle's to
 * capture. A copy that fails is logged, never thrown: the error that stopped
 * the run is the one that matters.
 */
export const keepTranscripts = async (
  box: Pick<Sandbox, "exec">,
  sessions: readonly SessionUsage[],
  logDir: string,
  branch: string
) => {
  for (const { id, role, costUsd } of sessions) {
    if (id === undefined || costUsd !== undefined) continue
    try {
      const printed = await box.exec(printTranscript(id))
      if (printed.exitCode !== 0) throw new Error(printed.stderr.trim())
      const path = transcriptFile(logDir, branch, role, id)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, printed.stdout)
      console.warn(`  Kept the ${role}'s transcript in ${path}.`)
    } catch (error) {
      console.error(
        `  Couldn't keep the transcript of the ${role}'s session ${id}:`,
        error
      )
    }
  }
}
