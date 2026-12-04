// `factory --review <ref>`: the reviewer alone, on a fresh local branch at
// `ref`, to replay a past review with this checkout's prompt. Nothing leaves
// the machine: no push, pull request, label or comment. The branch and the
// reviewer's commits on it stay, to compare with another replay of `ref`.

import { openSandbox, setUpSandbox } from "../../environment.mts"
import type { ResolvedFactory } from "../../shared/factory.mts"
import { readTicket } from "../../shared/github.mts"
import { git, onHost } from "../../shared/host.mts"
import { replayBranch } from "../../shared/replay.mts"
import { review } from "./review.mts"

const exists = (ref: string) => {
  try {
    git("rev-parse", "--verify", "--quiet", ref)
    return true
  } catch {
    return false
  }
}

/** Replay the reviewer on `ref`, which builds `issue`. */
export const replayReview = async (
  factory: ResolvedFactory,
  ref: string,
  issue: number,
  signal: AbortSignal
) => {
  const { names } = factory
  const commit = `${ref}^{commit}`
  if (!exists(commit)) {
    throw new Error(
      `--review: there's no commit ${ref} here. Fetch it first, such as a pull request's head with git fetch origin pull/<n>/head.`
    )
  }
  const ticket = onHost(`Reading issue #${issue}`, () =>
    readTicket(names, issue)
  )
  if (ticket === undefined) {
    throw new Error(
      `--review: you didn't write #${issue}, so the reviewer has no spec it can trust.`
    )
  }
  const start = git("rev-parse", commit)
  const branch = replayBranch(names, issue, (b) => exists(`refs/heads/${b}`))
  git("branch", branch, start)
  console.log(
    `  #${issue}: reviewing ${ref} (${start.slice(0, 7)}) on ${branch}`
  )

  await using box = await openSandbox(factory, branch, 1)
  await setUpSandbox(factory, box, signal)
  const { report } = await review(factory, box, { ...ticket, branch }, signal)
  return { branch, start, report }
}
