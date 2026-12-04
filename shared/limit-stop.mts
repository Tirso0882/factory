// Stopping a run near the subscription's limit: once the usage the sessions
// last saw passes `limits.stopAtLimitUsage`, no ticket or pull request
// starts, so those in flight have the room left to finish. The summary names
// what was left and when the limit resets.

import { type RateLimit, resetsText } from "./usage.mts"

/** The gate for a run that stops at `stopAt`, reading the last rate limit
 *  its sessions saw from `lastRateLimit`. No stop when `stopAt` is unset. */
export const limitStop = (
  stopAt: number | undefined,
  lastRateLimit: () => RateLimit | undefined
) => {
  let stoppedAt: RateLimit | undefined
  // A ticket held in one wave comes back in the next: it's listed once.
  const untouched = new Set<string>()
  return {
    /** Whether the ticket or pull request `subject` may start. One that
     *  may not is left untouched, for the summary. */
    mayStart: (subject: string) => {
      const last = lastRateLimit()
      if (
        stoppedAt === undefined &&
        stopAt !== undefined &&
        last?.utilization !== undefined &&
        last.utilization > stopAt
      ) {
        stoppedAt = last
      }
      if (stoppedAt === undefined) return true
      untouched.add(subject)
      return false
    },
    /** Whether the run has stopped starting work. */
    stopped: () => stoppedAt !== undefined,
    /** The summary's lines: none when the run never stopped for it. */
    summary: () => {
      if (stoppedAt === undefined) return []
      const { utilization, resetsAt } = stoppedAt
      return [
        `  ■ Stopped starting work: the subscription's usage reached ${utilization}, past limits.stopAtLimitUsage ${stopAt}.${resetsAt === undefined ? "" : ` It resets at ${resetsText(resetsAt)}.`}`,
        ...[...untouched].map((subject) => `  ○ ${subject}: left untouched`),
      ]
    },
  }
}
