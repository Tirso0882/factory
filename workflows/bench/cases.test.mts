// The bench cases this repo ships, checked without an agent: each probe
// fails at the case's commit, where its defect is, and passes on this
// checkout, where it's fixed. A case whose commit isn't in the clone is
// fetched from origin, as `factory bench` fetches it.

import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, it } from "node:test"
import {
  BENCH_DIR,
  CASE_FILE,
  ensureCommit,
  parseCase,
  runProbes,
} from "../../shared/bench.mts"

const ROOT = join(import.meta.dirname, "../..")

const git = (...args: string[]) =>
  execFileSync("git", ["-C", ROOT, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()

// A `node --test` run inside this one reports to it, and exits 0 whatever
// its tests do, while this variable is set.
const env = { ...process.env }
delete env["NODE_TEST_CONTEXT"]

/** Run `command` in a shell in `cwd`, as a sandbox's exec would. */
const execIn = (cwd: string) => (command: string) =>
  new Promise<{ exitCode: number }>((resolve, reject) => {
    const child = spawn(command, { cwd, env, shell: true, stdio: "ignore" })
    child.on("error", reject)
    child.on("close", (code) => resolve({ exitCode: code ?? 1 }))
  })

const dirs: string[] = []
after(() =>
  dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }))
)

/** The tree at `commit`, with this checkout's node_modules and the case's
 *  folder copied in: what the bench's sandbox sees, but for the reviewer's
 *  commits. */
const treeAt = (commit: string, name: string) => {
  const dir = mkdtempSync(join(tmpdir(), "factory-bench-"))
  dirs.push(dir)
  const archive = execFileSync("git", ["-C", ROOT, "archive", commit], {
    maxBuffer: 64 * 1024 * 1024,
  })
  execFileSync("tar", ["-x", "-C", dir], { input: archive })
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"))
  cpSync(join(ROOT, BENCH_DIR, name), join(dir, BENCH_DIR, name), {
    recursive: true,
  })
  return dir
}

const signal = new AbortController().signal

for (const name of readdirSync(join(ROOT, BENCH_DIR)).sort()) {
  const benchCase = parseCase(
    readFileSync(join(ROOT, BENCH_DIR, name, CASE_FILE), "utf8")
  )
  const caught = (cwd: string) =>
    runProbes(execIn(cwd), benchCase.probes, signal)

  describe(`the ${name} bench case`, () => {
    it("finds each defect at the case's commit", async () => {
      ensureCommit(git, benchCase)
      const results = await caught(treeAt(benchCase.commit, name))
      assert.deepEqual(
        results.filter((result) => result.caught),
        [],
        "a probe passed where its defect is"
      )
    })

    it("finds each defect fixed on this checkout", async () => {
      const results = await caught(ROOT)
      assert.deepEqual(
        results.filter((result) => !result.caught),
        [],
        "a probe failed where its defect is fixed"
      )
    })
  })
}
