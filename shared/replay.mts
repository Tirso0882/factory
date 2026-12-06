// Replaying a review: `factory --review <ref>` runs only the reviewer, on a
// fresh local branch at `ref`, to see what a prompt catches on a past branch.
// Pure: the host's git and gh stay in workflows/review/replay.mts.

import type { ReviewReport } from "./answers.mts"
import type { ResolvedNames } from "./factory.mts"
import { branchFor, issueFor } from "./tickets.mts"

/** The issue the replayed branch builds: the `--issue` you name, or the one
 *  in the ref's name if it's a factory branch. */
export const replayIssue = (
  names: ResolvedNames,
  ref: string,
  issues: readonly string[]
) => {
  if (issues.length > 1) {
    throw new Error(`--review takes one --issue, got ${issues.join(", ")}.`)
  }
  const [named] = issues
  if (named === undefined) {
    const fromRef = issueFor(names, ref)
    if (fromRef === undefined) {
      throw new Error(
        `--review ${ref} names no issue: add --issue <n>, the issue the branch builds.`
      )
    }
    return fromRef
  }
  const number = Number(named)
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`--issue takes issue numbers, got ${named}.`)
  }
  return number
}

/** The first replay branch of `issue` that isn't `taken`. Each replay gets its
 *  own, so the reviewer's commits from earlier replays stay to compare. */
export const replayBranch = (
  names: ResolvedNames,
  issue: number,
  taken: (branch: string) => boolean
) => {
  for (let k = 1; ; k++) {
    const branch = `${branchFor(names, issue)}-replay-${k}`
    if (!taken(branch)) return branch
  }
}

const STATUS = {
  met: "✓",
  "not-verifiable": "?",
  missing: "✗",
} as const

/** The reviewer's report, as the command prints it. */
export const reportLines = (report: ReviewReport) => {
  const list = (heading: string, items: readonly string[]) =>
    items.length === 0
      ? [`${heading}: none`]
      : [`${heading}:`, ...items.map((item) => `  - ${item}`)]
  return [
    "Criteria:",
    ...report.criteria.map(({ criterion, status, test }) => {
      const detail =
        status === "met"
          ? test
            ? ` (${test})`
            : ""
          : status === "missing"
            ? ": missing"
            : ": not verifiable in the sandbox"
      return `  ${STATUS[status]} ${criterion}${detail}`
    }),
    ...list("Changes", report.changes),
    ...list("Notes", report.notes),
    ...list(
      "Left unfixed",
      report.unfixed.map(({ finding, reason }) => `${finding} Why: ${reason}`)
    ),
  ]
}
