// Whether the factory turns on GitHub's auto-merge for a ticket's pull
// request, once CI passes on it. CI alone isn't enough evidence (#98 shipped
// two defects with CI green), so it needs every gate the run measured, and
// the project's `autoMerge`. Pure: the host runs the command and edits the
// body (workflows/implement/implement.mts).

import {
  type ReviewReport,
  autoMergedBody,
  unverifiedItems,
} from "./answers.mts"
import type { PassedCheck } from "./ci.mts"
import { type DiffSize, diffSizeText } from "./diff-size.mts"
import type { MergeMethod } from "./factory.mts"
import type { Finding } from "./weakened-checks.mts"

/** What a ticket's run measured of its pull request, once CI passed. */
export type Gates = {
  issue: number
  /** The reviewer's report. A pull request sent back through a review or
   *  updated has none, and stays a person's call. */
  report: ReviewReport | undefined
  /** The pull request's body as it stands, CI's note and ticks in it. */
  body: string
  /** The checks CI passed on the branch's head: the only evidence that
   *  covers a Not verified item. */
  checks: readonly PassedCheck[]
  /** The weakened checks that survived, the ones the pull request lists. */
  findings: readonly Finding[]
  /** The branch's size, when past `limits.largeDiffLines`. */
  largeDiff?: DiffSize
}

/** What the factory does with a pull request: `merge` runs `command` with
 *  gh and gives the pull request `body`. */
export type AutoMergeStep =
  | { status: "off" }
  | { status: "held"; gate: string }
  | { status: "merge"; method: MergeMethod; command: string[]; body: string }

/** How auto-merge ended for a pull request, for the run's summary. */
export type AutoMergeOutcome =
  | { status: "off" }
  | { status: "held"; gate: string }
  | { status: "on"; method: MergeMethod }

/** The line an auto-merged pull request's body ends with, so a person sees
 *  why it merged. */
const GATES_PASSED =
  "Every gate passed: the reviewer met every acceptance criterion, nothing is left under Not verified, no weakened check survived, no finding was left unfixed and the diff isn't large. So the factory turned on auto-merge, and GitHub merges this once the branch's protection rules pass."

const counted = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`

/** The reviewer's gate: every criterion met, and at least one. */
const reviewGate = ({ criteria }: ReviewReport) => {
  if (criteria.length === 0) return "the review lists no acceptance criterion"
  const missing = criteria.filter((c) => c.status === "missing").length
  const unverifiable = criteria.filter(
    (c) => c.status === "not-verifiable"
  ).length
  if (missing > 0) {
    const also = unverifiable > 0 ? `, ${unverifiable} not verifiable` : ""
    return `${counted(missing, "criterion", "criteria")} missing${also}`
  }
  if (unverifiable > 0) {
    return `${counted(unverifiable, "criterion", "criteria")} not verifiable`
  }
  return undefined
}

/** The first gate that holds the pull request, in words, or none. */
const firstHeldGate = (report: ReviewReport, gates: Gates) => {
  const review = reviewGate(report)
  if (review) return review
  const unverified = unverifiedItems(
    gates.body,
    gates.issue,
    gates.checks
  ).length
  if (unverified > 0) {
    return counted(unverified, "Not verified item", "Not verified items")
  }
  if (gates.findings.length > 0) {
    return counted(gates.findings.length, "weakened check", "weakened checks")
  }
  // The pull request lists them for a person, as it does a weakened check.
  if (report.unfixed.length > 0) {
    return `${counted(report.unfixed.length, "finding", "findings")} left unfixed`
  }
  if (gates.largeDiff) return `a large diff, ${diffSizeText(gates.largeDiff)}`
  return undefined
}

/**
 * What to do with `pullRequest` once CI passed on it: turn on auto-merge with
 * `method` only when every gate holds. With no `method`, or no review to
 * gate it on, the factory leaves it alone as it always has.
 */
export const autoMergeFor = (
  method: MergeMethod | undefined,
  pullRequest: string,
  gates: Gates
): AutoMergeStep => {
  if (method === undefined || gates.report === undefined) {
    return { status: "off" }
  }
  const gate = firstHeldGate(gates.report, gates)
  if (gate) return { status: "held", gate }
  return {
    status: "merge",
    method,
    // `--auto` leaves the merge to GitHub, once branch protection passes.
    command: ["pr", "merge", pullRequest, "--auto", `--${method}`],
    body: autoMergedBody(gates.body, GATES_PASSED),
  }
}

/** The run summary's line for ticket `issue`'s pull request, if any. */
export const autoMergeSummary = (issue: number, outcome: AutoMergeOutcome) => {
  switch (outcome.status) {
    case "off":
      return undefined
    case "held":
      return `#${issue}: left for you: ${outcome.gate}`
    case "on":
      return `#${issue}: every gate passed, auto-merge on (${outcome.method})`
  }
}

/** What `GET /repos/{repo}` says about auto-merge. GitHub leaves the field
 *  out for a token without admin access. */
export type RepoSettings = { allow_auto_merge?: boolean }

/**
 * Why the project's `autoMerge` can't work on this repo, for `factory
 * check`, or nothing.
 */
export const repoAutoMergeProblem = (
  method: MergeMethod | undefined,
  repo: RepoSettings
) => {
  if (method === undefined || repo.allow_auto_merge === true) return undefined
  return repo.allow_auto_merge === false
    ? 'autoMerge: the repo doesn\'t allow auto-merge. Turn on "Allow auto-merge" in its Settings, under General, or leave autoMerge out.'
    : 'autoMerge: GitHub didn\'t say whether the repo allows auto-merge, as for a token without admin access. Check that "Allow auto-merge" is on in its Settings, under General, or leave autoMerge out.'
}
