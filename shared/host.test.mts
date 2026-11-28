import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, beforeEach, describe, it } from "node:test"
import { HostError, push, remoteHead } from "./host.mts"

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
