// What the host runs itself: git and gh, outside any sandbox. They run in the
// working directory, which the CLI sets to the project's root before it loads
// this (cli.mts).

import { execFileSync } from "node:child_process"
import { largeDiff } from "./diff-size.mts"
import { githubRepo } from "./remote.mts"

export const host = (command: string, args: string[], input?: string) =>
  execFileSync(command, args, {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  }).trim()

export const git = (...args: string[]) => host("git", args)
export const gh = (...args: string[]) => host("gh", args)
export const ghJson = <T,>(...args: string[]) => JSON.parse(gh(...args)) as T

// The repo the host pushes to. Its owner is the one whose issues, reviews and
// comments the factory acts on.
const { nameWithOwner, owner } = githubRepo(git("remote", "get-url", "origin"))
export const REPO = nameWithOwner
export const OWNER = owner

export const isAheadOfBase = (baseRef: string, branch: string) => {
  try {
    return Number(git("rev-list", "--count", `${baseRef}..${branch}`)) > 0
  } catch {
    return false // the branch doesn't exist yet
  }
}

/**
 * How large `branch`'s diff against `baseRef` is, if it has more changed lines
 * than `limit`. `lockfiles`, paths from the repo's root, are left out: a
 * dependency bump rewrites thousands of their lines that nobody reviews.
 */
export const largeBranchDiff = (
  baseRef: string,
  branch: string,
  lockfiles: readonly string[],
  limit: number
) =>
  largeDiff(
    onHost(`Measuring ${branch}'s diff`, () =>
      git(
        "diff",
        "--numstat",
        "--find-renames",
        "--no-ext-diff",
        `${baseRef}...${branch}`,
        "--",
        ".",
        ...lockfiles.map((path) => `:(exclude,top)${path}`)
      )
    ),
    limit
  )

/**
 * Commit what a session left uncommitted in `worktree`, untracked files too
 * and ignored ones not, so the work travels with the branch rather than dying
 * with the worktree. Whether there was anything to commit.
 */
export const commitWorkInProgress = (worktree: string, issue: number) => {
  const inWorktree = (...args: string[]) => git("-C", worktree, ...args)
  if (inWorktree("status", "--porcelain") === "") return false
  inWorktree("add", "--all")
  // A salvage commit: the project's hooks judge finished work, not this.
  inWorktree(
    "commit",
    "--quiet",
    "--no-verify",
    "-m",
    `wip(factory): work in progress on #${issue}`
  )
  return true
}

/**
 * Remove the worktree a crashed run left on `branch`. Its commits stay. Given
 * the ticket's `issue`, it commits the worktree's uncommitted work first.
 */
export const discardWorktree = (branch: string, issue?: number) => {
  const entries = git("worktree", "list", "--porcelain").split("\n\n")
  for (const entry of entries) {
    const path = /^worktree (.+)$/m.exec(entry)?.[1]
    // Line by line: `git` trims the output, so the last entry has no "\n".
    if (path && entry.split("\n").includes(`branch refs/heads/${branch}`)) {
      if (issue !== undefined) {
        let committed: boolean
        try {
          committed = commitWorkInProgress(path, issue)
        } catch (error) {
          // Removing it now would lose the work, so the ticket waits for a
          // person to settle it.
          throw new HostError(
            `The stale worktree for ${branch} has work the factory couldn't commit: ${String(error).split("\n")[0]} Commit or discard the work in ${path}, then run again.`,
            { cause: error }
          )
        }
        if (committed) {
          console.warn(
            `  Committed the uncommitted work in a stale worktree for ${branch} as work in progress.`
          )
        }
      }
      console.warn(`  Removing a stale worktree for ${branch} at ${path}.`)
      git("worktree", "remove", "--force", path)
    }
  }
  git("worktree", "prune")
}

export const deleteBranch = (branch: string) => {
  discardWorktree(branch)
  try {
    git("branch", "-D", branch)
  } catch {
    // It doesn't exist.
  }
}

/** The host couldn't push or reach GitHub: not the ticket's fault either. */
export class HostError extends Error {}

export const onHost = <T,>(what: string, run: () => T) => {
  try {
    return run()
  } catch (error) {
    throw new HostError(`${what} failed: ${String(error).split("\n")[0]}`, {
      cause: error,
    })
  }
}

/** The commit `branch` is at on GitHub, or "" when GitHub has no such branch. */
export const remoteHead = (branch: string) =>
  onHost(
    `Reading ${branch} on GitHub`,
    () => git("ls-remote", "origin", `refs/heads/${branch}`).split("\t")[0]!
  )

/**
 * Push `branch` over `onGitHub`, the commit it was at on GitHub when the run
 * started ("" for none). The branch belongs to the factory, but the lease
 * refuses to overwrite a commit someone else pushed during the run. It is
 * pinned to that commit, not to origin/<branch>, which any `git fetch` in this
 * clone moves on to theirs.
 */
export const push = (branch: string, onGitHub: string) => {
  try {
    onHost(`Pushing ${branch}`, () =>
      git(
        "push",
        `--force-with-lease=refs/heads/${branch}:${onGitHub}`,
        "origin",
        `${branch}:${branch}`
      )
    )
  } catch (error) {
    // git's words for a lease that no longer holds.
    if (
      error instanceof HostError &&
      /\((stale info|fetch first)\)/.test(String(error.cause))
    ) {
      throw new HostError(
        `${branch} changed on GitHub during the run, so the factory didn't overwrite it. The next run starts from what GitHub has.`,
        { cause: error }
      )
    }
    throw error
  }
}

/** Whether commit `ancestor` is in `descendant`'s history. */
export const isAncestor = (ancestor: string, descendant: string) => {
  try {
    git("merge-base", "--is-ancestor", ancestor, descendant)
    return true
  } catch {
    return false
  }
}

/**
 * Point the local `branch` at its head on GitHub, where a person may have
 * pushed since; that head, for `push`'s lease. It refuses to drop local
 * commits that never reached GitHub. So it discards a stale worktree's
 * uncommitted work rather than commit it: that commit would be one more it
 * refuses to drop, and the branch could never be fetched again.
 */
export const fetchBranch = (branch: string) =>
  onHost(`Fetching ${branch}`, () => {
    discardWorktree(branch)
    const remote = `refs/remotes/origin/${branch}`
    git("fetch", "--quiet", "origin", `+refs/heads/${branch}:${remote}`)
    const local = `refs/heads/${branch}`
    let exists = true
    try {
      git("rev-parse", "--verify", "--quiet", local)
    } catch {
      exists = false
    }
    if (exists && !isAncestor(local, remote)) {
      throw new Error(`${branch} has local commits that aren't on GitHub.`)
    }
    git("branch", "--force", branch, remote)
    return git("rev-parse", remote)
  })
