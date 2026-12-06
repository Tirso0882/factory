// Phases 2 to 4 for one ticket: implement, review, publish, CI, with the
// checks run in the sandbox after the implementer and after the reviewer,
// and the branch scanned for a check it weakens after each fix, CI's too. It ends with a pull request
// whose CI passes, or with the ticket handed to a person.

import { openSandbox, setUpSandbox } from "./environment.mts"
import type { AutoMergeOutcome } from "./shared/auto-merge.mts"
import { type DiffSize, diffSizeText } from "./shared/diff-size.mts"
import { type ResolvedFactory, limitText } from "./shared/factory.mts"
import { SandboxSetupError } from "./shared/setup.mts"
import {
  TicketFailure,
  errorSummary,
  isApiTrouble,
  stopRunFor,
} from "./shared/failures.mts"
import {
  clearInProgress,
  handToHuman,
  markInProgress,
} from "./shared/github.mts"
import type { Ticket } from "./shared/tickets.mts"
import { keepTranscripts } from "./shared/transcripts.mts"
import { runUsage } from "./shared/usage.mts"
import {
  HostError,
  commitWorkInProgress,
  discardWorktree,
  isAheadOfBase,
  largeBranchDiff,
  remoteHead,
} from "./shared/host.mts"
import {
  NO_FAILURE,
  implement,
  untilCiPasses,
  untilSandboxChecksPass,
} from "./workflows/implement/implement.mts"
import { publish } from "./workflows/publish/publish.mts"
import { review } from "./workflows/review/review.mts"

/**
 * Commit what a stopped session left uncommitted, before the sandbox closes
 * and takes the worktree with it. It never hides the error that stopped it.
 */
const keepWorkInProgress = (worktree: string, ticket: Ticket) => {
  try {
    if (commitWorkInProgress(worktree, ticket.number)) {
      console.warn(
        `  Committed the uncommitted work on ${ticket.branch} as work in progress.`
      )
    }
  } catch (error) {
    console.error(
      `  Couldn't commit the uncommitted work on ${ticket.branch}:`,
      error
    )
  }
}

/**
 * The branch's size as it ships, if past `limits.largeDiffLines`. A flag, never
 * a gate: a branch the host can't measure goes out unflagged.
 */
const measure = (factory: ResolvedFactory, ticket: Ticket) => {
  try {
    const size = largeBranchDiff(
      factory.names.baseRef,
      ticket.branch,
      factory.lockfiles,
      factory.limits.largeDiffLines
    )
    if (size)
      console.warn(`  #${ticket.number} is large: ${diffSizeText(size)}.`)
    return size
  } catch (error) {
    console.error(`  Couldn't measure ${ticket.branch}'s diff:`, error)
    return undefined
  }
}

const buildTicket = async (
  factory: ResolvedFactory,
  ticket: Ticket,
  slot: number,
  signal: AbortSignal,
  progress: Progress
): Promise<{ pullRequest: string; autoMerge: AutoMergeOutcome }> => {
  discardWorktree(ticket.branch, ticket.number)
  // Where GitHub has the branch now, so no push overwrites what a person
  // pushes to it during the run.
  const onGitHub = remoteHead(ticket.branch)
  await using box = await openSandbox(factory, ticket.branch, slot)
  try {
    await setUpSandbox(factory, box, signal)

    await implement(
      factory,
      box,
      ticket,
      NO_FAILURE,
      factory.limits.implementIterations,
      signal
    )
    if (!isAheadOfBase(factory.names.baseRef, ticket.branch)) {
      throw new TicketFailure("The implementer finished without a commit.")
    }
    await untilSandboxChecksPass(factory, box, ticket, signal)

    const { report, session: reviewerSession } = await review(
      factory,
      box,
      ticket,
      signal
    )
    // The branch as it ships: what this scan leaves, the pull request lists,
    // and these results are its evidence.
    const { findings, results } = await untilSandboxChecksPass(
      factory,
      box,
      ticket,
      signal
    )
    progress.largeDiff = measure(factory, ticket)
    const pullRequest = await publish(
      factory,
      box,
      ticket,
      reviewerSession,
      results,
      onGitHub,
      findings,
      progress.largeDiff,
      report.unfixed,
      signal
    )
    progress.pullRequest = pullRequest

    const autoMerge = await untilCiPasses(
      factory,
      box,
      ticket,
      pullRequest,
      findings,
      signal,
      { report, largeDiff: progress.largeDiff }
    )
    return { pullRequest, autoMerge }
  } catch (error) {
    keepWorkInProgress(box.worktreePath, ticket)
    await keepTranscripts(
      box,
      runUsage
        .sessions()
        .filter(({ subject }) => subject === `#${ticket.number}`),
      factory.logDir,
      ticket.branch
    )
    throw error
  }
}

/** What a ticket's run has got to, for when it stops. */
type Progress = { pullRequest?: string; largeDiff?: DiffSize }

/** How a ticket ended. `largeDiff` is its branch's size, when past
 *  `limits.largeDiffLines`, for the run's summary, and `autoMerge` whether
 *  its pull request auto-merges or which gate held it. */
export type Outcome = (
  | { status: "ready"; pullRequest: string; autoMerge: AutoMergeOutcome }
  | { status: "handed-off"; reason: string }
  | { status: "interrupted"; reason: string }
) & { largeDiff?: DiffSize }

/**
 * What a ticket that failed comes to. A failure every other ticket would hit
 * too, such as the subscription's limit, stops the run through `stop`.
 * `deadline` is the ticket's own.
 */
export const ticketFailed = (
  factory: ResolvedFactory,
  error: unknown,
  stop: AbortController,
  deadline: AbortSignal
): Exclude<Outcome, { status: "ready" }> => {
  stopRunFor(error, stop)
  // Not the ticket's fault: leave it labelled for the next run. A failed
  // setup counts too: its output stays in this log, never on the issue.
  if (
    stop.signal.aborted ||
    error instanceof HostError ||
    error instanceof SandboxSetupError ||
    isApiTrouble(error)
  ) {
    return { status: "interrupted", reason: errorSummary(error) }
  }
  // The comment is public, so it carries only the reasons written here and
  // the implementer's own blocked reason, never raw error output.
  const reason =
    error instanceof TicketFailure
      ? error.message
      : deadline.aborted
        ? `It ran past its ${limitText(factory.timeouts.ticketMs)} limit.`
        : "The factory hit an unexpected error. Its log on the factory host has the details."
  return { status: "handed-off", reason }
}

/**
 * Build one ticket in sandbox `slot`. `stop` is the whole run's: an agent that
 * can't log in, or the subscription's limit, stops it. The ticket carries the
 * in-progress label while it runs, whatever the outcome.
 */
export const runTicket = async (
  factory: ResolvedFactory,
  ticket: Ticket,
  slot: number,
  stop: AbortController
): Promise<Outcome> => {
  const deadline = AbortSignal.timeout(factory.timeouts.ticketMs)
  const signal = AbortSignal.any([stop.signal, deadline])
  const progress: Progress = {}
  try {
    markInProgress(factory.names, ticket.number)
    const built = await buildTicket(factory, ticket, slot, signal, progress)
    return { status: "ready", ...built, largeDiff: progress.largeDiff }
  } catch (error) {
    console.error(`  ✗ #${ticket.number} (${ticket.branch}):`, error)
    const outcome = {
      ...ticketFailed(factory, error, stop, deadline),
      largeDiff: progress.largeDiff,
    }
    if (outcome.status === "handed-off") {
      try {
        handToHuman(factory.names, ticket, outcome.reason, progress.pullRequest)
      } catch (labelError) {
        console.error(`  Couldn't relabel #${ticket.number}:`, labelError)
      }
    }
    return outcome
  } finally {
    clearInProgress(factory.names, ticket.number)
  }
}
