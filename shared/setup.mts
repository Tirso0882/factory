// Running setup steps in a fresh sandbox. Pure apart from the sandbox it's
// given, so the tests can hand it a fake one (setup.test.mts).

import type { Sandbox } from "@ai-hero/sandcastle"
import { until } from "./until.mts"

export type SetupStep = { command: string; timeoutSeconds?: number }

const DEFAULT_SETUP_TIMEOUT_SECONDS = 120
const MAX_SETUP_OUTPUT_LINES = 30

/** How long a step gets to exit after its deadline's TERM, before KILL. */
const KILL_GRACE_SECONDS = 30

/** What a step under a deadline exits with when the deadline ended it:
 *  coreutils' `timeout` uses 124, and the watchdog below does too. */
const TIMED_OUT = 124
const KILLED = 137

/** A setup step failed: the sandbox isn't fit for an agent. */
export class SandboxSetupError extends Error {}

/** `text` as one word for `sh`. */
export const shellQuote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

/**
 * `command` as a script for `sh` that ends it after `seconds`: TERM, then
 * KILL after the grace, exiting 124 if the deadline ended it.
 *
 * Linux has coreutils' `timeout`; macOS has none, so there a watchdog does
 * its work. With job control (`set -m`; macOS's sh is bash) the step gets a
 * process group of its own, so the signals reach what it started, as
 * `timeout`'s do. A shell without it (dash) can signal only the step's own
 * shell, and what that started runs on, holding `exec()` open until it ends;
 * no supported host has such a shell and no `timeout`.
 */
const withDeadline = (command: string, seconds: number) => {
  const step = shellQuote(command)
  const grace = KILL_GRACE_SECONDS
  // `-$pid` signals the group; it fails where there's none.
  const signal = (name: string, pid: string) =>
    `{ kill -${name} -${pid} 2>/dev/null || kill -${name} ${pid}; }`
  return [
    "if command -v timeout >/dev/null 2>&1; then",
    `  exec timeout --kill-after=${grace} ${seconds} sh -c ${step}`,
    "fi",
    // The shell's own messages (job control's notices, as bash 5.2 and 3.2
    // print them) would land in the step's output: they go nowhere, and the
    // step keeps the real stderr, kept on fd 3.
    "exec 3>&2 2>/dev/null",
    "set -m",
    "start=$(date +%s)",
    `sh -c ${step} 2>&3 3>&- & pid=$!`,
    `(sleep ${seconds}; ${signal("TERM", "$pid")}; sleep ${grace}; ${signal("KILL", "$pid")}) >/dev/null 2>&1 3>&- & watchdog=$!`,
    "wait $pid; code=$?",
    signal("TERM", "$watchdog"),
    // Ended by a signal at or past the deadline: the watchdog's.
    `if [ $code -gt 128 ] && [ $(($(date +%s) - start)) -ge ${seconds} ]; then exit ${TIMED_OUT}; fi`,
    "exit $code",
  ].join("\n")
}

/**
 * Run the setup steps in the sandbox, side by side, and throw if any fails.
 * Once `signal` aborts it rejects at once with the signal's reason, leaving
 * the steps to end when the sandbox closes.
 *
 * Not `onSandboxReady` hooks: Sandcastle 0.18.0's `createSandbox()` rejects
 * when a hook fails, but it still ignores the hook's `timeoutMs`
 * (mattpocock/sandcastle#907), so a hung install would hold the sandbox until
 * the ticket's own limit. The steps run here instead, each under a deadline of
 * its own (`withDeadline`) because `exec()` takes none. Once a release honours
 * `timeoutMs`, they can go back to being hooks.
 */
export const runSetupSteps = async (
  box: Pick<Sandbox, "exec">,
  steps: readonly SetupStep[],
  signal: AbortSignal
) => {
  // `until` would reject too, but only after the steps had started.
  signal.throwIfAborted()
  const running = Promise.all(
    steps.map(async (step) => {
      const seconds = step.timeoutSeconds ?? DEFAULT_SETUP_TIMEOUT_SECONDS
      const result = await box.exec(withDeadline(step.command, seconds))
      return { step, seconds, result }
    })
  )
  const results = await until(running, signal)
  const failed = results.filter((r) => r.result.exitCode !== 0)
  if (failed.length === 0) return
  const summary = failed
    .map(({ step, seconds, result }) =>
      // KILL after the grace leaves 137.
      result.exitCode === TIMED_OUT || result.exitCode === KILLED
        ? `\`${step.command}\` timed out after ${seconds}s`
        : `\`${step.command}\` exited ${result.exitCode}`
    )
    .join("; ")
  const output = failed
    .map(({ step, result }) => {
      const tail = `${result.stdout}\n${result.stderr}`
        .trim()
        .split("\n")
        .slice(-MAX_SETUP_OUTPUT_LINES)
        .join("\n")
      return `--- ${step.command}\n${tail}`
    })
    .join("\n")
  throw new SandboxSetupError(`Sandbox setup failed: ${summary}.\n${output}`)
}
