// The factory: plan → implement → review → pull request → CI, in waves.
//
//   Update     Each wave starts by merging origin/main into every open factory
//              pull request that conflicts with it. The host merges, and an
//              agent resolves the conflicts if there are any. A pull request
//              that is only behind merges cleanly and is left alone.
//   Address    Each factory pull request you labelled `ready-for-agent` goes
//              back to an agent with your unresolved review comments. It fixes
//              or answers them in the pull request's sandbox; the host pushes,
//              posts its replies, removes the label and waits for CI.
//   Plan       The host lists the open `ready-for-agent` issues you wrote and
//              drops any with an open blocker, an open factory pull request or
//              another run's `factory:in-progress` label (stale after
//              `timeouts.ticketMs`). The host runs the checks on the base
//              branch in a sandbox, once per base commit, and stops the run
//              if one fails. A planner picks the tickets that can be built
//              side by side.
//   Implement  Each issue gets a sandbox (the host's own: bwrap or seatbelt)
//              on `factory/issue-<n>`, branched from origin/main. The
//              implementer builds it and the reviewer checks it against the
//              coding standards and the issue. After each, the host runs the
//              checks in the sandbox; on a failure the implementer gets their
//              output, up to `limits.maxCheckFixes` times.
//   Publish    A writer drafts the pull request body, with the `pr` skill if
//              the config lists it, and the host pushes the branch and opens
//              the pull request. One past `limits.largeDiffLines` changed
//              lines, lockfiles left out, opens by saying it may be worth
//              splitting.
//   CI         The host waits for the checks on the pushed commit. On a failure
//              the implementer gets the failing log, up to `limits.maxCiFixes`
//              times. Once it passes, with `autoMerge` set, the host turns on
//              GitHub's auto-merge for a pull request that passes every gate.
//
// Past `limits.stopAtLimitUsage` of the subscription's limit, no ticket or
// pull request starts, and those in flight finish.
//
// A ticket or pull request carries `factory:in-progress` while a run works on
// it, and loses it on every outcome.
//
// Nothing merges by itself unless the project sets `autoMerge`: you merge the
// pull requests, and a later run picks up what they unblock. Even then, a pull
// request that fails a gate, or that a review or an update sent back, waits
// for you. A ticket the factory can't finish is relabelled
// `ready-for-human` with a comment, so no run retries it.
//
// Worktrees branch from origin/main and the host pushes from refs, so the
// checkout you start it from can be on any branch, with uncommitted work.
//
// Where things are:
//   .factory/factory.config.mts   the project's settings: limits, labels,
//                        models, toolchains, services, its sandbox's variables
//   cli.mts              the `factory` command, which loads them
//   shared/factory.mts   the settings' defaults, resolved for a run
//   shared/              host commands, tickets, CI, retries
//   workflows/<name>/    one agent each, its code next to its prompt
//   ticket.mts           one ticket from sandbox to CI result
//   environment.mts      the sandbox built from the config's declarations
//   **/*.test.mts        `npm test`; `npm run typecheck` covers it all too
//
// Usage, in the project's repo:
//   factory check --quick               # first
//   factory                             # the backlog
//   factory --issue 160 --parallel 1
//   factory --update-pr 187             # only merge main into it
//   factory --address-pr 187            # only address your review of it
//   factory --review abc1234 --issue 67 # only the reviewer, on a local branch

import { parseArgs } from "node:util"
import { openSandbox, startServices, stopServices } from "./environment.mts"
import { autoMergeSummary } from "./shared/auto-merge.mts"
import { baseCheck } from "./shared/base-check.mts"
import { diffSizeText } from "./shared/diff-size.mts"
import { type ResolvedFactory, capParallel } from "./shared/factory.mts"
import {
  conflictingPullRequests,
  loadTickets,
  openFactoryPullRequests,
} from "./shared/github.mts"
import { deleteBranch, git } from "./shared/host.mts"
import type { FactoryPullRequest } from "./shared/pull-requests.mts"
import { limitStop } from "./shared/limit-stop.mts"
import { replayIssue, reportLines } from "./shared/replay.mts"
import { runUsage } from "./shared/usage.mts"
import { type Outcome, runTicket } from "./ticket.mts"
import {
  type AddressOutcome,
  addressPullRequest,
} from "./workflows/address-review/address-review.mts"
import { plan } from "./workflows/plan/plan.mts"
import { preflight } from "./workflows/preflight/preflight.mts"
import { replayReview } from "./workflows/review/replay.mts"
import {
  type UpdateOutcome,
  updatePullRequest,
} from "./workflows/update-branch/update-branch.mts"

/** A run of the factory on the project `factory` describes. `args` are the
 *  command line's options: `--issue`, `--parallel`, `--update-pr`,
 *  `--address-pr` and `--review`. */
export const runFactory = async (
  factory: ResolvedFactory,
  args: readonly string[]
) => {
  const { names, limits } = factory
  const { baseBranch, baseRef, readyLabel, humanLabel } = names

  // -------------------------------------------------------------------------
  // Command line
  // -------------------------------------------------------------------------

  const { values: cli } = parseArgs({
    args: [...args],
    options: {
      issue: { type: "string", multiple: true },
      parallel: { type: "string" },
      "update-pr": { type: "string" },
      "address-pr": { type: "string" },
      review: { type: "string" },
    },
  })

  const onlyIssues = new Set((cli.issue ?? []).map(Number))
  // `limits.parallel` is already capped at the project's `maxSlots`.
  const asked = Number(cli.parallel ?? limits.parallel)
  if (cli.parallel !== undefined && (!Number.isInteger(asked) || asked < 1)) {
    throw new Error(
      `--parallel takes a positive whole number, got ${cli.parallel}.`
    )
  }
  const parallel = capParallel(factory, asked)
  if (parallel < asked) {
    console.warn(
      `--parallel ${asked} is more than the project's maxSlots: running ${parallel} at once.`
    )
  }
  if ([...onlyIssues].some((n) => !Number.isInteger(n) || n < 1)) {
    throw new Error(
      `--issue takes issue numbers, got ${cli.issue?.join(", ")}.`
    )
  }

  const pullRequestOption = (name: "update-pr" | "address-pr") => {
    const value = cli[name]
    if (value === undefined) return undefined
    const number = Number(value)
    if (!Number.isInteger(number) || number < 1) {
      throw new Error(`--${name} takes a pull request number, got ${value}.`)
    }
    return number
  }

  const onlyUpdate = pullRequestOption("update-pr")
  const onlyAddress = pullRequestOption("address-pr")
  if (onlyUpdate !== undefined && onlyAddress !== undefined) {
    throw new Error("--update-pr and --address-pr run on their own: pick one.")
  }
  // --issue names the spec here, not a ticket to build.
  const onlyReview =
    cli.review === undefined
      ? undefined
      : {
          ref: cli.review,
          issue: replayIssue(names, cli.review, cli.issue ?? []),
        }
  if (
    onlyReview !== undefined &&
    (onlyUpdate !== undefined || onlyAddress !== undefined)
  ) {
    throw new Error(
      "--review runs on its own: drop --update-pr and --address-pr."
    )
  }
  if (
    (onlyUpdate !== undefined || onlyAddress !== undefined) &&
    onlyIssues.size > 0
  ) {
    throw new Error(
      "--update-pr and --address-pr run on their own: drop --issue."
    )
  }

  // -------------------------------------------------------------------------
  // Stopping and the concurrency cap
  // -------------------------------------------------------------------------

  // Ctrl-C stops the agents in flight and still tears everything down. A second
  // Ctrl-C exits at once.
  const stop = new AbortController()
  process.on("SIGINT", () => {
    if (stop.signal.aborted) process.exit(130)
    console.warn(
      "\nStopping: killing the agents in flight. Ctrl-C again to quit."
    )
    stop.abort(new Error("Stopped by Ctrl-C."))
  })

  // At most `size` tasks run at once, and each holds a numbered slot, 1 to
  // `size`, while it runs. The project's `env(slot)` keeps parallel sandboxes
  // apart, such as one Redis database each (.factory/factory.config.mts). A
  // task's slot frees as it ends, but its worktree stays until no sandbox is
  // open (openSandbox in environment.mts).
  const createSlotPool = (size: number) => {
    const free = Array.from({ length: size }, (_, i) => i + 1)
    const waiting: ((slot: number) => void)[] = []
    const acquire = () =>
      free.length > 0
        ? Promise.resolve(free.shift()!)
        : new Promise<number>((resolve) => waiting.push(resolve))
    const release = (slot: number) => {
      const next = waiting.shift()
      if (next) next(slot)
      else free.push(slot)
    }
    return async <T,>(task: (slot: number) => Promise<T>) => {
      const slot = await acquire()
      try {
        return await task(slot)
      } finally {
        release(slot)
      }
    }
  }

  // -------------------------------------------------------------------------
  // Main loop
  // -------------------------------------------------------------------------

  const withSlot = createSlotPool(parallel)
  // Past `limits.stopAtLimitUsage`, nothing more starts: what's in flight
  // finishes on what's left of the subscription's limit.
  const limitGate = limitStop(limits.stopAtLimitUsage, runUsage.lastRateLimit)
  // A task the run stopped first still starts, to report itself interrupted.
  const mayStart = (subject: string) =>
    stop.signal.aborted || limitGate.mayStart(subject)
  const done = new Set<number>()
  const outcomes = new Map<number, Outcome>()
  const updates = new Map<number, UpdateOutcome>()
  const reviewOutcomes = new Map<number, AddressOutcome>()
  let replayed: Awaited<ReturnType<typeof replayReview>> | undefined

  const updatePullRequests = (pullRequests: readonly FactoryPullRequest[]) =>
    Promise.all(
      pullRequests.map((pr) =>
        withSlot(async (slot) => {
          if (!mayStart(`PR #${pr.number}`)) return
          console.log(
            `  PR #${pr.number}: merging ${baseRef} into ${pr.headRefName}`
          )
          updates.set(
            pr.number,
            stop.signal.aborted
              ? { status: "interrupted", reason: "The run stopped first." }
              : await updatePullRequest(factory, pr, slot, stop)
          )
        })
      )
    )

  const addressPullRequests = (pullRequests: readonly FactoryPullRequest[]) =>
    Promise.all(
      pullRequests.map((pr) =>
        withSlot(async (slot) => {
          if (!mayStart(`PR #${pr.number}`)) return
          console.log(`  PR #${pr.number}: addressing your review`)
          reviewOutcomes.set(
            pr.number,
            stop.signal.aborted
              ? { status: "interrupted", reason: "The run stopped first." }
              : await addressPullRequest(factory, pr, slot, stop)
          )
        })
      )
    )

  // One pull request you named, whatever GitHub says of it or its labels.
  const onePullRequest = (number: number) => {
    git("fetch", "--quiet", "origin", baseBranch)
    const pr = openFactoryPullRequests(names).find((p) => p.number === number)
    if (pr === undefined) {
      console.warn(`PR #${number} isn't an open factory pull request.`)
    }
    return pr
  }

  // The checks on the base branch, in a sandbox on a branch of its own that
  // goes when the sandbox does.
  const checkBase = baseCheck({
    open: async () => {
      const branch = names.baseCheckBranch
      console.log(`Running the checks on ${baseRef} before any ticket starts.`)
      deleteBranch(branch)
      const box = await openSandbox(factory, branch, 0)
      return {
        ...box,
        [Symbol.asyncDispose]: async () => {
          await box[Symbol.asyncDispose]()
          deleteBranch(branch)
        },
      }
    },
    setup: factory.sandbox.setup,
    checks: factory.checks,
  })

  // What the sessions cost prints even when the run throws, as it does
  // when preflight fails.
  try {
    await preflight(factory, stop.signal)

    const runWaves = async () => {
      for (
        let wave = 1;
        wave <= limits.maxWaves && !stop.signal.aborted;
        wave++
      ) {
        console.log(`\n=== Wave ${wave}/${limits.maxWaves} ===\n`)
        git("fetch", "--quiet", "origin", baseBranch)

        // A pull request this run couldn't update waits for the next run: it
        // has its comment, or the failure is in this log.
        const conflicting = (
          await conflictingPullRequests(factory, stop.signal)
        ).filter(
          (pr) => (updates.get(pr.number)?.status ?? "updated") === "updated"
        )
        if (conflicting.length > 0) {
          console.log(
            `${conflicting.length} pull request(s) conflict with ${baseBranch}:`
          )
          await updatePullRequests(conflicting)
        }
        if (stop.signal.aborted) break

        // A pull request is addressed once a run, and not while it conflicts.
        const sentBack = openFactoryPullRequests(names, readyLabel).filter(
          (pr) =>
            !reviewOutcomes.has(pr.number) &&
            (updates.get(pr.number)?.status ?? "updated") === "updated"
        )
        if (sentBack.length > 0) {
          console.log(
            `${sentBack.length} pull request(s) sent back for review:`
          )
          await addressPullRequests(sentBack)
        }
        if (stop.signal.aborted) break

        const candidates = loadTickets(factory, done, onlyIssues)
        if (candidates.length === 0) {
          console.log("No open, unblocked tickets. Exiting.")
          break
        }
        // Each ticket is left untouched, and the planner doesn't run.
        for (const ticket of candidates) limitGate.mayStart(`#${ticket.number}`)
        if (limitGate.stopped()) {
          console.log(
            "Usage is past limits.stopAtLimitUsage: no more tickets start."
          )
          break
        }

        // A check that fails on the base fails on every ticket's branch: the
        // run stops before any agent pays to find that out.
        try {
          await checkBase(git("rev-parse", baseRef), stop.signal)
        } catch (error) {
          if (stop.signal.aborted) break
          throw error
        }

        // One ticket, or tickets you named, need no planner.
        const tickets =
          candidates.length <= 1 || onlyIssues.size > 0
            ? candidates
            : await plan(factory, candidates, stop.signal)
        if (tickets.length === 0) {
          console.log("The planner chose no tickets. Exiting.")
          break
        }
        console.log(`${tickets.length} ticket(s), at most ${parallel} at once:`)
        for (const t of tickets)
          console.log(`  #${t.number}: ${t.title} → ${t.branch}`)

        await Promise.all(
          tickets.map((ticket) =>
            withSlot(async (slot) => {
              if (!mayStart(`#${ticket.number}`)) return
              done.add(ticket.number)
              outcomes.set(
                ticket.number,
                stop.signal.aborted
                  ? { status: "interrupted", reason: "The run stopped first." }
                  : await runTicket(factory, ticket, slot, stop)
              )
            })
          )
        )

        // Tickets you named run once.
        if (onlyIssues.size > 0) break
      }
    }

    const runOne = async () => {
      if (onlyUpdate !== undefined) {
        const pr = onePullRequest(onlyUpdate)
        if (pr) await updatePullRequests([pr])
      } else if (onlyAddress !== undefined) {
        const pr = onePullRequest(onlyAddress)
        if (pr) await addressPullRequests([pr])
      } else if (onlyReview !== undefined) {
        replayed = await replayReview(
          factory,
          onlyReview.ref,
          onlyReview.issue,
          stop.signal
        )
      } else {
        await runWaves()
      }
    }

    startServices(factory)
    try {
      await runOne()
    } finally {
      stopServices(factory)
    }

    console.log("\n=== Summary ===\n")
    // Why the run stopped early, such as the subscription's limit and when it
    // resets: what's left keeps its label for a later run.
    if (stop.signal.aborted) {
      const why: unknown = stop.signal.reason
      console.log(`  ■ ${why instanceof Error ? why.message : String(why)}`)
    }
    for (const line of limitGate.summary()) console.log(line)
    for (const [number, update] of updates) {
      switch (update.status) {
        case "updated":
          console.log(
            `  ↻ PR #${number}: ${baseBranch} merged in, ${update.merge}`
          )
          break
        case "failed":
          console.log(
            `  ✗ PR #${number}: not updated, commented: ${update.reason}`
          )
          break
        case "interrupted":
          console.log(`  … PR #${number}: not updated: ${update.reason}`)
          break
      }
    }
    for (const [number, address] of reviewOutcomes) {
      switch (address.status) {
        case "addressed":
          console.log(
            `  ✎ PR #${number}: review addressed: ${address.commits} commit(s), ${address.replies} reply(ies), ${address.comments} comment(s)`
          )
          break
        case "nothing to do":
          console.log(`  ✎ PR #${number}: nothing actionable, commented`)
          break
        case "failed":
          console.log(
            `  ✗ PR #${number}: review not addressed, commented: ${address.reason}`
          )
          break
        case "interrupted":
          console.log(
            `  … PR #${number}: interrupted, still ${readyLabel}: ${address.reason}`
          )
          break
      }
    }
    for (const [number, outcome] of outcomes) {
      switch (outcome.status) {
        case "ready":
          console.log(
            `  ✓ #${number}: CI passes, ready for review: ${outcome.pullRequest}`
          )
          break
        case "handed-off":
          console.log(
            `  → #${number}: relabelled ${humanLabel}: ${outcome.reason}`
          )
          break
        case "interrupted":
          console.log(
            `  … #${number}: interrupted, still ${readyLabel}: ${outcome.reason}`
          )
          break
      }
      const autoMerge =
        outcome.status === "ready"
          ? autoMergeSummary(number, outcome.autoMerge)
          : undefined
      if (autoMerge) console.log(`    ${autoMerge}`)
      if (outcome.largeDiff) {
        console.log(
          `    #${number} is large, ${diffSizeText(outcome.largeDiff)}: it may be worth splitting.`
        )
      }
    }
    if (replayed !== undefined) {
      console.log(
        `  ✎ ${replayed.branch}: reviewed from ${replayed.start.slice(0, 7)}, with this checkout's prompt`
      )
      for (const line of reportLines(replayed.report))
        console.log(`    ${line}`)
    }
    if (
      outcomes.size === 0 &&
      updates.size === 0 &&
      reviewOutcomes.size === 0 &&
      replayed === undefined &&
      !limitGate.stopped()
    )
      console.log("  Nothing ran.")
  } finally {
    for (const line of runUsage.summary()) console.log(line)
  }
}
