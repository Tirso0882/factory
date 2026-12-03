// Test helpers for the tests that open real sandboxes: a throwaway repo to
// branch from, and whether bwrap can start on this host.

import { execFileSync } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** A throwaway repo with one commit on `main`, for createSandbox() to branch
 *  from. The caller removes it. */
export const tempRepo = () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-test-repo-"))
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" })
  git("init", "--quiet", "--initial-branch=main")
  git(
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--quiet",
    "--allow-empty",
    "--message=init"
  )
  return dir
}

/** Why a test of the real bwrap() can't run here, or false if it can. Ubuntu's
 *  AppArmor may stop bwrap starting. */
export const withoutBwrap = (): string | false => {
  const reason = "needs a Linux host where bwrap can start"
  if (process.platform !== "linux") return reason
  try {
    execFileSync("bwrap", ["--ro-bind", "/", "/", "true"], { stdio: "ignore" })
    return false
  } catch {
    return reason
  }
}
