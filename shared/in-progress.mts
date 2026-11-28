// Whether a run already works on a ticket: the in-progress label, and when it
// was added. Pure: no git or gh here, so the tests fake the host as data
// (in-progress.test.mts).

import { type ResolvedFactory, limitText } from "./factory.mts"

/** A label added to an issue, and when, from its timeline. */
export type LabelEvent = { label: string; at: string }

/** What the in-progress label says of a ticket. `since` is when it was added. */
export type Claim =
  | { status: "free" }
  | { status: "taken"; since: number }
  | { status: "stale"; since?: number }

/**
 * For `gh api --paginate --jq` on an issue's timeline: each label added, one a
 * line, as its time then its name. The time has no space; the name may.
 */
export const LABEL_EVENTS_JQ =
  '.[] | select(.event == "labeled") | .created_at + " " + .label.name'

export const parseLabelEvents = (text: string): LabelEvent[] =>
  text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const space = line.indexOf(" ")
      return { at: line.slice(0, space), label: line.slice(space + 1) }
    })

/**
 * Whether a run is on the ticket with `labels`. A label added more than
 * `timeouts.ticketMs` ago is stale: no run can still be on it, so a killed run
 * can't block the ticket forever.
 */
export const claimOn = (
  { names, timeouts }: ResolvedFactory,
  labels: readonly string[],
  events: readonly LabelEvent[],
  now: number
): Claim => {
  const label = names.inProgressLabel
  if (!labels.includes(label)) return { status: "free" }
  const added = events
    .filter((e) => e.label === label)
    .map((e) => Date.parse(e.at))
    .filter((at) => !Number.isNaN(at))
  if (added.length === 0) return { status: "stale" }
  const since = Math.max(...added)
  return now - since > timeouts.ticketMs
    ? { status: "stale", since }
    : { status: "taken", since }
}

const minutesAgo = (since: number, now: number) => {
  const minutes = Math.round((now - since) / 60_000)
  return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`
}

/** What the run's output says of a ticket that isn't free: skipped, or taken
 *  over from a stale label. */
export const claimNote = (
  { names, timeouts }: ResolvedFactory,
  claim: Exclude<Claim, { status: "free" }>,
  now: number
) => {
  const label = names.inProgressLabel
  if (claim.status === "taken") {
    return `skipped: another factory run is on it, labelled ${label} ${minutesAgo(claim.since, now)}`
  }
  const age =
    claim.since === undefined
      ? "with no record of when it was added"
      : `added ${minutesAgo(claim.since, now)}, past the ${limitText(timeouts.ticketMs)} limit`
  return `found a stale ${label} label, ${age}: treating it as free`
}
