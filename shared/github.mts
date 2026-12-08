// Talking to GitHub about tickets: which issues the factory builds, and
// handing one to a person.

import { setTimeout as sleep } from "node:timers/promises"
import type { ResolvedFactory, ResolvedNames } from "./factory.mts"
import { OWNER, REPO, gh, ghJson, host, onHost } from "./host.mts"
import {
  LABEL_EVENTS_JQ,
  claimNote,
  claimOn,
  parseLabelEvents,
} from "./in-progress.mts"
import {
  type FactoryPullRequest,
  type GhMergeability,
  partitionByMergeability,
} from "./pull-requests.mts"
import {
  type GhPullRequestComment,
  type GhReview,
  type GhReviewThread,
  fromFactory,
  ownerFeedback,
} from "./review-feedback.mts"
import {
  type GhIssue,
  type GhParentIssue,
  type Ticket,
  branchFor,
  issueFor,
  ticketText,
} from "./tickets.mts"

const parentOf = (issue: number) => {
  try {
    return ghJson<GhParentIssue>("api", `repos/${REPO}/issues/${issue}/parent`)
  } catch {
    return undefined // It has no parent.
  }
}

/**
 * The open pull requests the factory opened, only those with `label` if you
 * name one. A fork can name its branch like the factory's, so only your own,
 * from this repo, count.
 */
export const openFactoryPullRequests = (
  names: ResolvedNames,
  label?: string
): FactoryPullRequest[] =>
  ghJson<
    (FactoryPullRequest & {
      author: { login: string }
      isCrossRepository: boolean
    })[]
  >(
    "pr",
    "list",
    "--repo",
    REPO,
    "--state",
    "open",
    "--limit",
    "100",
    ...(label === undefined ? [] : ["--label", label]),
    "--json",
    "number,title,body,headRefName,author,isCrossRepository"
  )
    .filter(
      (pr) =>
        pr.headRefName.startsWith(names.branchPrefix) &&
        pr.author.login === OWNER &&
        !pr.isCrossRepository
    )
    .map(({ number, title, body, headRefName }) => ({
      number,
      title,
      body,
      headRefName,
    }))

const readMergeability = (numbers: readonly number[]) =>
  numbers.map((n) => ghJson<GhMergeability>("api", `repos/${REPO}/pulls/${n}`))

/** The factory's open pull requests that conflict with the base. */
export const conflictingPullRequests = async (
  factory: ResolvedFactory,
  signal: AbortSignal
) => {
  const open = openFactoryPullRequests(factory.names)
  let { conflicting, unknown } = partitionByMergeability(
    readMergeability(open.map((pr) => pr.number))
  )
  if (unknown.length > 0) {
    await sleep(factory.timeouts.mergeabilityRecheckMs, undefined, {
      signal,
    }).catch(() => undefined)
    if (signal.aborted) return []
    const second = partitionByMergeability(readMergeability(unknown))
    conflicting = [...conflicting, ...second.conflicting]
    for (const n of second.unknown) {
      console.warn(
        `  PR #${n} skipped: GitHub hasn't worked out whether it merges.`
      )
    }
  }
  return open.filter((pr) => conflicting.includes(pr.number))
}

/** Issue `number` as a ticket, or nothing if you didn't write it. */
export const readTicket = (
  names: ResolvedNames,
  number: number
): Ticket | undefined => {
  const issue = ghJson<GhIssue>(
    "issue",
    "view",
    String(number),
    "--repo",
    REPO,
    "--json",
    "number,title,body,author,comments"
  )
  if (issue.author.login !== OWNER) return undefined
  return {
    number,
    title: issue.title,
    branch: branchFor(names, number),
    text: ticketText(issue, OWNER, parentOf(number)),
  }
}

/** The ticket a factory branch builds, if its name has one you wrote. */
export const ticketForBranch = (names: ResolvedNames, branch: string) => {
  const number = issueFor(names, branch)
  return number === undefined
    ? undefined
    : onHost(`Reading issue #${number}`, () => readTicket(names, number))
}

/** Comment on a pull request, signed as the factory's own. */
export const commentOnPullRequest = (number: number, body: string) =>
  host(
    "gh",
    ["pr", "comment", String(number), "--repo", REPO, "--body-file", "-"],
    fromFactory(body)
  )

/** Reply in the thread of review comment `databaseId`, as the factory. */
export const replyToReviewComment = (
  pullRequest: number,
  databaseId: number,
  body: string
) =>
  host(
    "gh",
    [
      "api",
      "--method",
      "POST",
      `repos/${REPO}/pulls/${pullRequest}/comments/${databaseId}/replies`,
      "--input",
      "-",
    ],
    JSON.stringify({ body: fromFactory(body) })
  )

/**
 * Change the labels of issue or pull request `number` through the REST API.
 * Not `gh issue edit` or `gh pr edit`: they still ask for Projects (classic),
 * which GitHub now refuses. A label that's already off is fine.
 */
const relabel = (
  number: number,
  { add = [], remove = [] }: { add?: string[]; remove?: string[] }
) => {
  if (add.length > 0) {
    host(
      "gh",
      [
        "api",
        "--method",
        "POST",
        `repos/${REPO}/issues/${number}/labels`,
        "--input",
        "-",
      ],
      JSON.stringify({ labels: add })
    )
  }
  for (const label of remove) {
    try {
      gh(
        "api",
        "--method",
        "DELETE",
        `repos/${REPO}/issues/${number}/labels/${encodeURIComponent(label)}`
      )
    } catch (error) {
      if (!String(error).includes("HTTP 404")) throw error
    }
  }
}

/**
 * Label ticket or pull request `number` as one this run works on. The label
 * comes off first, so a stale one left by a killed run doesn't keep its old
 * date: the timeline dates it to this run.
 */
export const markInProgress = (names: ResolvedNames, number: number) =>
  onHost(`Labelling #${number} ${names.inProgressLabel}`, () => {
    relabel(number, { remove: [names.inProgressLabel] })
    relabel(number, { add: [names.inProgressLabel] })
  })

/** Take the in-progress label off `number`. A failure is only logged: the
 *  label goes stale after `timeouts.ticketMs` anyway. */
export const clearInProgress = (names: ResolvedNames, number: number) => {
  try {
    relabel(number, { remove: [names.inProgressLabel] })
  } catch (error) {
    console.error(
      `  Couldn't remove ${names.inProgressLabel} from #${number}:`,
      error
    )
  }
}

/** Each label added to issue `number`, and when, from its timeline. */
const labelEvents = (number: number) =>
  parseLabelEvents(
    gh(
      "api",
      "--paginate",
      `repos/${REPO}/issues/${number}/timeline?per_page=100`,
      "--jq",
      LABEL_EVENTS_JQ
    )
  )

export const removeReadyLabel = (names: ResolvedNames, pullRequest: number) =>
  relabel(pullRequest, { remove: [names.readyLabel] })

const REVIEW_THREADS_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100) {
        nodes {
          id
          isResolved
          isOutdated
          comments(first: 50) {
            nodes { id databaseId path line originalLine body author { login } }
          }
        }
      }
    }
  }
}`

/**
 * Your feedback on pull request `number` (see review-feedback.mts), and the
 * REST id of each thread comment the agent may answer.
 */
export const readFeedback = (number: number) => {
  const [owner = "", repo = ""] = REPO.split("/")
  const threads = ghJson<{
    data: {
      repository: {
        pullRequest: { reviewThreads: { nodes: GhReviewThread[] } }
      }
    }
  }>(
    "api",
    "graphql",
    "-F",
    `owner=${owner}`,
    "-F",
    `repo=${repo}`,
    "-F",
    `number=${number}`,
    "-f",
    `query=${REVIEW_THREADS_QUERY}`
  ).data.repository.pullRequest.reviewThreads.nodes
  const { comments } = ghJson<{ comments: GhPullRequestComment[] }>(
    "pr",
    "view",
    String(number),
    "--repo",
    REPO,
    "--json",
    "comments"
  )
  const reviews = ghJson<GhReview[]>(
    "api",
    `repos/${REPO}/pulls/${number}/reviews?per_page=100`
  )
  return ownerFeedback(OWNER, { threads, comments, reviews })
}

/**
 * The open, unblocked tickets you wrote that no pull request covers yet.
 * `onlyIssues`, when not empty, limits them to the issues you named.
 */
export const loadTickets = (
  factory: ResolvedFactory,
  done: ReadonlySet<number>,
  onlyIssues: ReadonlySet<number>
) => {
  const { names } = factory
  const inFlight = new Set(
    openFactoryPullRequests(names).map((pr) => pr.headRefName)
  )
  const issues = ghJson<(GhIssue & { labels: { name: string }[] })[]>(
    "issue",
    "list",
    "--repo",
    REPO,
    "--state",
    "open",
    "--label",
    names.readyLabel,
    "--limit",
    "100",
    "--json",
    "number,title,body,author,comments,labels"
  )

  const tickets: Ticket[] = []
  for (const issue of issues) {
    const skip = (reason: string) => {
      if (onlyIssues.has(issue.number)) {
        console.warn(`  #${issue.number} skipped: ${reason}.`)
      }
    }
    if (onlyIssues.size > 0 && !onlyIssues.has(issue.number)) continue
    if (done.has(issue.number)) continue
    if (issue.author.login !== OWNER) {
      console.warn(`  #${issue.number} skipped: written by someone else.`)
      continue
    }
    if (inFlight.has(branchFor(names, issue.number))) {
      skip("its pull request is open")
      continue
    }
    const blockedBy = Number(
      gh(
        "api",
        `repos/${REPO}/issues/${issue.number}`,
        "--jq",
        ".issue_dependencies_summary.blocked_by // 0"
      )
    )
    if (blockedBy > 0) {
      skip(`${blockedBy} open blocker(s)`)
      continue
    }
    const labels = issue.labels.map((label) => label.name)
    if (labels.includes(names.inProgressLabel)) {
      const now = Date.now()
      const claim = claimOn(factory, labels, labelEvents(issue.number), now)
      if (claim.status !== "free") {
        // Always said: another run, or a stale label, is news.
        console.warn(`  #${issue.number} ${claimNote(factory, claim, now)}.`)
        if (claim.status === "taken") continue
      }
    }
    tickets.push({
      number: issue.number,
      title: issue.title,
      branch: branchFor(names, issue.number),
      text: ticketText(issue, OWNER, parentOf(issue.number)),
    })
  }
  for (const n of onlyIssues) {
    if (!issues.some((issue) => issue.number === n)) {
      console.warn(`  #${n} skipped: not an open ${names.readyLabel} issue.`)
    }
  }
  return tickets
}

/** Take the ticket off the factory and say why on the issue. */
export const handToHuman = (
  names: ResolvedNames,
  ticket: Ticket,
  reason: string,
  pullRequest?: string
) => {
  const where = pullRequest
    ? `**Pull request:** ${pullRequest}`
    : `**Branch:** \`${ticket.branch}\`, on the factory host only (never pushed).`
  // The human label first: if the second call fails, the ticket keeps both
  // labels rather than neither.
  relabel(ticket.number, {
    add: [names.humanLabel],
    remove: [names.readyLabel],
  })
  host(
    "gh",
    [
      "issue",
      "comment",
      String(ticket.number),
      "--repo",
      REPO,
      "--body-file",
      "-",
    ],
    [
      "The factory stopped on this ticket and handed it to a person.",
      `**Why:** ${reason}`,
      where,
      `To give it back, close any open factory pull request and swap \`${names.humanLabel}\` for \`${names.readyLabel}\`. The next run continues from the branch's commits.`,
    ].join("\n\n")
  )
}

/**
 * Send a ticket the planner found not ready back to its author, with why:
 * it trades the ready label for the needs-info label, so no run builds it
 * until a person readies it again.
 */
export const sendBack = (
  names: ResolvedNames,
  ticket: Ticket,
  reason: string
) =>
  onHost(`Sending #${ticket.number} back to ${names.needsInfoLabel}`, () => {
    // The needs-info label first: if a later call fails, the ticket keeps both
    // labels rather than neither.
    relabel(ticket.number, {
      add: [names.needsInfoLabel],
      remove: [names.readyLabel],
    })
    host(
      "gh",
      [
        "issue",
        "comment",
        String(ticket.number),
        "--repo",
        REPO,
        "--body-file",
        "-",
      ],
      [
        "The factory's planner sent this ticket back before building it.",
        `**Why:** ${reason}`,
        `To give it back, change the ticket, then swap \`${names.needsInfoLabel}\` for \`${names.readyLabel}\`.`,
      ].join("\n\n")
    )
  })
