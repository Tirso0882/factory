import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, beforeEach, describe, it } from "node:test"
import {
  HostError,
  commitWorkInProgress,
  discardWorktree,
  largeBranchDiff,
  push,
  remoteHead,
} from "./host.mts"

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim()

const dirs: string[] = []
after(() =>
  dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }))
)

/** A clone the host works in, its GitHub, and a person's clone of it. */
const setUp = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "factory-host-")))
  dirs.push(root)
  const github = join(root, "github.git")
  git(root, "init", "--quiet", "--bare", github)
  const clone = (name: string) => {
    const dir = join(root, name)
    git(root, "clone", "--quiet", github, dir)
    git(dir, "config", "user.name", "test")
    git(dir, "config", "user.email", "test@example.com")
    git(dir, "config", "commit.gpgsign", "false")
    return dir
  }
  const host = clone("host")
  git(host, "commit", "--quiet", "--allow-empty", "-m", "base")
  git(host, "push", "--quiet", "origin", "HEAD:refs/heads/main")
  return { host, person: clone("person") }
}

const commit = (dir: string, message: string) => {
  git(dir, "commit", "--quiet", "--allow-empty", "-m", message)
  return git(dir, "rev-parse", "HEAD")
}

const onGitHub = (dir: string, branch: string) =>
  git(dir, "ls-remote", "origin", `refs/heads/${branch}`).split("\t")[0]

describe("pushing a factory branch", () => {
  let host: string
  let person: string
  const branch = "factory/issue-7"

  beforeEach(() => {
    ;({ host, person } = setUp())
    // The host runs git in the working directory, as the CLI sets it.
    process.chdir(host)
  })

  it("reads no head for a branch GitHub doesn't have", () => {
    assert.equal(remoteHead(branch), "")
  })

  it("pushes a new branch", () => {
    git(host, "switch", "--quiet", "-c", branch)
    const mine = commit(host, "mine")
    push(branch, "")
    assert.equal(onGitHub(host, branch), mine)
  })

  it("pushes over the commit the run started from", () => {
    git(host, "switch", "--quiet", "-c", branch)
    const start = commit(host, "first")
    git(host, "push", "--quiet", "origin", branch)
    assert.equal(remoteHead(branch), start)
    git(host, "commit", "--quiet", "--amend", "--allow-empty", "-m", "redone")
    push(branch, start)
    assert.equal(onGitHub(host, branch), git(host, "rev-parse", "HEAD"))
  })

  it("keeps a person's commit pushed during the run, even after a fetch", () => {
    git(host, "switch", "--quiet", "-c", branch)
    const start = commit(host, "first")
    git(host, "push", "--quiet", "origin", branch)
    git(person, "fetch", "--quiet", "origin")
    git(person, "switch", "--quiet", branch)
    const theirs = commit(person, "theirs")
    git(person, "push", "--quiet", "origin", branch)
    // Someone's `git fetch` in the host's clone moves origin/<branch> on.
    git(host, "fetch", "--quiet", "origin")
    commit(host, "mine")
    assert.throws(
      () => push(branch, start),
      (error) =>
        error instanceof HostError &&
        /factory\/issue-7 changed on GitHub during the run/.test(error.message)
    )
    assert.equal(onGitHub(host, branch), theirs)
  })

  it("keeps a branch that appeared on GitHub during the run", () => {
    git(person, "switch", "--quiet", "-c", branch)
    const theirs = commit(person, "theirs")
    git(person, "push", "--quiet", "origin", branch)
    git(host, "switch", "--quiet", "-c", branch)
    commit(host, "mine")
    assert.throws(() => push(branch, ""), HostError)
    assert.equal(onGitHub(host, branch), theirs)
  })
})

describe("keeping the work of a ticket that stopped", () => {
  let worktree: string
  const branch = "factory/issue-7"

  beforeEach(() => {
    const { host } = setUp()
    process.chdir(host)
    writeFileSync(join(host, ".gitignore"), "*.log\n")
    git(host, "add", ".gitignore")
    git(host, "commit", "--quiet", "-m", "ignore logs")
    worktree = join(host, "..", "worktree")
    git(host, "worktree", "add", "--quiet", "-b", branch, worktree)
  })

  it("commits changed and untracked files as work in progress", () => {
    writeFileSync(join(worktree, ".gitignore"), "*.log\n*.tmp\n")
    writeFileSync(join(worktree, "new.ts"), "export {}\n")
    assert.equal(commitWorkInProgress(worktree, 7), true)
    assert.equal(
      git(worktree, "log", "-1", "--format=%s"),
      "wip(factory): work in progress on #7"
    )
    assert.equal(
      git(worktree, "show", "--name-only", "--format=", "HEAD"),
      ".gitignore\nnew.ts"
    )
    assert.equal(git(worktree, "status", "--porcelain"), "")
  })

  it("leaves ignored files out of the commit", () => {
    writeFileSync(join(worktree, "new.ts"), "export {}\n")
    writeFileSync(join(worktree, "run.log"), "noise\n")
    commitWorkInProgress(worktree, 7)
    assert.equal(
      git(worktree, "show", "--name-only", "--format=", "HEAD"),
      "new.ts"
    )
  })

  it("makes no commit for a clean worktree", () => {
    const before = git(worktree, "rev-parse", "HEAD")
    assert.equal(commitWorkInProgress(worktree, 7), false)
    assert.equal(git(worktree, "rev-parse", "HEAD"), before)
  })

  it("commits a stale worktree's work to the branch before removing it", () => {
    writeFileSync(join(worktree, "new.ts"), "export {}\n")
    discardWorktree(branch, 7)
    assert.equal(
      git(process.cwd(), "log", "-1", "--format=%s", branch),
      "wip(factory): work in progress on #7"
    )
    assert.doesNotMatch(git(process.cwd(), "worktree", "list"), /issue-7/)
  })

  it("keeps a stale worktree whose work it couldn't commit, and says what to do", () => {
    writeFileSync(join(worktree, "new.ts"), "export {}\n")
    // A session killed in the middle of a git command leaves its lock.
    writeFileSync(
      join(git(worktree, "rev-parse", "--git-dir"), "index.lock"),
      ""
    )
    assert.throws(
      () => discardWorktree(branch, 7),
      (error) =>
        error instanceof HostError &&
        /Commit or discard the work in .*worktree, then run again\./.test(
          error.message
        )
    )
    assert.match(git(process.cwd(), "worktree", "list"), /issue-7/)
  })
})

describe("measuring a ticket's branch", () => {
  const branch = "factory/issue-7"
  const lines = (n: number) => "line\n".repeat(n)

  beforeEach(() => {
    const { host } = setUp()
    process.chdir(host)
    git(host, "switch", "--quiet", "-c", branch)
    writeFileSync(join(host, "orders.ts"), lines(500))
    writeFileSync(join(host, "orders.test.ts"), lines(300))
    writeFileSync(join(host, "package-lock.json"), lines(2000))
    git(host, "add", ".")
    git(host, "commit", "--quiet", "-m", "orders")
  })

  it("flags a branch over the limit, its lockfiles left out", () => {
    assert.deepEqual(
      largeBranchDiff("origin/main", branch, ["package-lock.json"], 700),
      {
        lines: 800,
        files: 2,
      }
    )
  })

  it("doesn't flag a branch under the limit once its lockfiles are left out", () => {
    assert.equal(
      largeBranchDiff("origin/main", branch, ["package-lock.json"], 800),
      undefined
    )
  })
})
