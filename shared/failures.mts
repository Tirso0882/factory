// Telling the ticket's failures from the model API's, retrying the API's, and
// stopping the run for a failure every ticket would hit.

import { setTimeout as sleep } from "node:timers/promises"
import type { Retries } from "./factory.mts"
import { resetsText } from "./usage.mts"

/** A ticket the factory can't finish, for a reason a person should read. */
export class TicketFailure extends Error {}

/** The start of an error, the only part read: further down is agent output. */
const head = (error: unknown) => String(error).slice(0, 500)

/**
 * An error in one line, for the run's summary: its first line, with the next
 * one when the first ends in a colon, as an agent's "claude-code exited with
 * code 1:" does before the reason. Further down is agent output.
 */
export const errorSummary = (error: unknown) => {
  const [first = "", next = ""] = String(error).split("\n")
  const lead = first.trimEnd()
  return lead.endsWith(":") && next.trim() !== ""
    ? `${lead} ${next.trim()}`
    : first
}

/**
 * Trouble with the model API or the network, not with the ticket. Only the
 * start of the error is read: further down is agent output, and a ticket about
 * rate limits talks about 429s.
 */
export const isApiTrouble = (error: unknown) =>
  /overloaded|rate.?limit|\b429\b|\b5(00|02|03|29)\b|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(
    head(error)
  )

/**
 * The agent can't log in. Every other ticket would fail the same way, so the
 * run stops, and no ticket is handed off for it.
 */
export const isAuthFailure = (error: unknown) =>
  /Failed to authenticate|\b401\b|invalid x-api-key|OAuth (access )?token/i.test(
    head(error)
  )

/**
 * The subscription's usage limit. It resets in hours, so a retry can't pass it
 * and every other ticket would hit it too: the run stops. Claude Code words it
 * "hit your limit", "hit your 5-hour limit" or "hit your session limit",
 * depending on its version.
 */
export const isLimitReached = (error: unknown) =>
  /hit your (?!rate )(?:[\w-]+ )?limit|usage limit/i.test(head(error))

/** When the limit resets, as the message words it, if it says. */
const limitResets = (error: unknown) => {
  const start = head(error)
  const worded = /\bresets (?:at )?([^\n·|]+)/i.exec(start)?.[1]?.trim()
  if (worded) return worded
  // Older Claude Code: "Claude usage limit reached|<epoch seconds>".
  const epoch = /usage limit reached\|(\d{10})\b/i.exec(start)?.[1]
  return epoch === undefined ? undefined : resetsText(Number(epoch))
}

/**
 * Stop the whole run for a failure every other ticket would hit too: an agent
 * that can't log in, or the subscription's limit. The reason says why, for the
 * summary.
 */
export const stopRunFor = (error: unknown, stop: AbortController) => {
  if (isAuthFailure(error)) {
    stop.abort(
      new Error(
        "The agent can't log in: renew CLAUDE_CODE_OAUTH_TOKEN with `claude setup-token`."
      )
    )
  } else if (isLimitReached(error)) {
    const resets = limitResets(error)
    stop.abort(
      new Error(
        resets
          ? `The subscription limit was reached. It resets ${resets}: run the factory again then.`
          : "The subscription limit was reached: run the factory again once it resets."
      )
    )
  }
}

/**
 * Run `run`, again after API trouble, up to `retries.agentAttempts` times.
 * Before each retry `keepFailedSession` may keep the failed session and name
 * it, for the next try to resume; without one it starts fresh.
 */
export const withRetry = async <T,>(
  label: string,
  retries: Retries,
  signal: AbortSignal,
  run: (resume: string | undefined) => Promise<T>,
  keepFailedSession: () => Promise<string | undefined> = async () => undefined
) => {
  let resume: string | undefined
  for (let attempt = 1; ; attempt++) {
    try {
      return await run(resume)
    } catch (error) {
      if (
        attempt >= retries.agentAttempts ||
        !isApiTrouble(error) ||
        isLimitReached(error)
      ) {
        throw error
      }
      resume = await keepFailedSession()
      console.warn(
        `  ${label} hit API trouble. ${resume === undefined ? "Retrying" : "Resuming its session"} in ${retries.delayMs / 1000}s (${attempt}/${retries.agentAttempts}).`
      )
      await sleep(retries.delayMs, undefined, { signal })
    }
  }
}
