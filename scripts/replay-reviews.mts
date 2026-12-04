// Replays past reviews with two review prompts and scores the known defects
// each catches, so a prompt change ships only if it catches as many (#67).
//
//   node scripts/replay-reviews.mts run [--cases <file>] [--baseline <rev>]
//                                       [--runs <n>] [--out <dir>]
//   node scripts/replay-reviews.mts score <dir>/grades.json
//
// `run` replays each case's ref with `factory --review`, once per run with
// the baseline's prompt (`--baseline`, default main, from a worktree) and
// once with this checkout's: the candidate. It needs a model, so a person
// runs it. Agent runs vary, so each prompt runs `--runs` times (default 2).
// It writes grades.json and review.md to `--out` (default under
// .factory/logs/). A person reads each run's report and commits in review.md
// and sets each defect in grades.json to true (caught) or false (missed);
// `score` then counts them. The replay branches stay, to compare.

import { spawn } from "node:child_process"
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"

export type Defect = { id: string; description: string; fixedBy?: string }
export type Case = { issue: number; ref: string; defects: Defect[] }
export type Arm = "baseline" | "candidate"
export type Run = {
  arm: Arm
  issue: number
  ref: string
  run: number
  branch: string | undefined
  /** The reviewer's commits on the replay branch, as `<sha> <subject>`. */
  commits: string[]
  /** What `factory --review` printed: the reviewer's report, or the error. */
  report: string
  /** Each known defect's grade: null until a person grades it. */
  caught: Record<string, boolean | null>
}
export type Grades = {
  baseline: string
  candidate: string
  cases: Case[]
  runs: Run[]
}

const ARMS: readonly Arm[] = ["baseline", "candidate"]

/** The cases file: a JSON list of `{ issue, ref, defects }`. */
export const parseCases = (json: string): Case[] => {
  const raw: unknown = JSON.parse(json)
  if (!Array.isArray(raw)) throw new Error("The cases file holds a JSON list.")
  return raw.map((entry: Partial<Case>, i): Case => {
    const at = `case ${i + 1}`
    if (!Number.isInteger(entry.issue)) {
      throw new Error(`${at} needs an issue number: the issue its ref builds.`)
    }
    const issue = entry.issue as number
    if (typeof entry.ref !== "string" || entry.ref === "") {
      throw new Error(
        `${at} (#${issue}) needs a ref: the implementer's last commit.`
      )
    }
    const defects = entry.defects ?? []
    if (defects.length === 0) {
      throw new Error(
        `${at} (#${issue}) lists no defects for the reviewer to catch.`
      )
    }
    const ids = new Set<string>()
    for (const { id } of defects) {
      if (ids.has(id)) {
        throw new Error(`${at} (#${issue}): defect id ${id} appears twice.`)
      }
      ids.add(id)
    }
    return { issue, ref: entry.ref, defects }
  })
}

/** The branch `factory --review` put the replay on, from what it printed. */
export const replayedBranch = (output: string) =>
  /reviewing .* on (\S+)\s*$/m.exec(output)?.[1]

export type ArmScore = {
  caught: number
  graded: number
  commits: number
  runs: number
}
export type Score = {
  baseline: string
  candidate: string
  arms: Record<Arm, ArmScore>
  /** Defects the candidate caught in fewer runs than the baseline. */
  missed: string[]
  ships: boolean
}

/** Counts the graded catches of each prompt. The candidate ships if it
 *  catches at least as many known defects as the baseline. */
export const scoreReplays = (grades: Grades): Score => {
  const arms = {} as Record<Arm, ArmScore>
  const catches = { baseline: new Map(), candidate: new Map() } as Record<
    Arm,
    Map<string, number>
  >
  for (const arm of ARMS) {
    const runs = grades.runs.filter((r) => r.arm === arm)
    if (runs.length === 0) throw new Error(`There's no ${arm} run to score.`)
    const score = { caught: 0, graded: 0, commits: 0, runs: runs.length }
    for (const run of runs) {
      score.commits += run.commits.length
      for (const [id, caught] of Object.entries(run.caught)) {
        if (caught === null) {
          throw new Error(
            `${arm} #${run.issue} run ${run.run}: ${id} isn't graded. Set it to true or false in grades.json.`
          )
        }
        score.graded++
        if (caught) {
          score.caught++
          catches[arm].set(id, (catches[arm].get(id) ?? 0) + 1)
        }
      }
    }
    arms[arm] = score
  }
  const missed = [...catches.baseline]
    .filter(([id, n]) => (catches.candidate.get(id) ?? 0) < n)
    .map(([id]) => id)
  return {
    baseline: grades.baseline,
    candidate: grades.candidate,
    arms,
    missed,
    ships: arms.candidate.caught >= arms.baseline.caught,
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

/** The score, as `score` prints it. */
export const scoreLines = (score: Score) => [
  ...ARMS.map((arm) => {
    const { caught, graded, commits, runs } = score.arms[arm]
    return `${arm} (${score[arm]}): caught ${caught} of ${graded} known defects, ${plural(commits, "reviewer commit")} over ${plural(runs, "run")}`
  }),
  ...(score.missed.length > 0
    ? [
        `Missed by the candidate where the baseline caught it: ${score.missed.join(", ")}`,
      ]
    : []),
  score.ships
    ? "Ships: the candidate catches as many known defects as the baseline."
    : "Doesn't ship: the candidate catches fewer known defects than the baseline.",
]

/** One run, for review.md: what to read before grading it. */
const runSection = (run: Run, defects: Defect[]) =>
  [
    `## ${run.arm}: #${run.issue} at ${run.ref}, run ${run.run}`,
    "",
    `Branch: ${run.branch ?? "none, the replay failed"}`,
    "",
    "Reviewer commits:",
    "",
    ...(run.commits.length > 0 ? run.commits.map((c) => `- ${c}`) : ["- none"]),
    "",
    "Known defects to grade in grades.json:",
    "",
    ...defects.map(
      (d) =>
        `- ${d.id}: ${d.description}${d.fixedBy ? ` (fixed by ${d.fixedBy})` : ""}`
    ),
    "",
    "Report:",
    "",
    "```",
    run.report.trim(),
    "```",
    "",
  ].join("\n")

// The edges: git, the factory command and files.

const capture = (
  command: string,
  args: readonly string[],
  { echo = false } = {}
): Promise<{ code: number | null; output: string }> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["inherit", "pipe", "pipe"] })
    let output = ""
    const take = (chunk: Buffer, to: NodeJS.WriteStream) => {
      output += chunk.toString()
      if (echo) to.write(chunk)
    }
    child.stdout.on("data", (chunk: Buffer) => take(chunk, process.stdout))
    child.stderr.on("data", (chunk: Buffer) => take(chunk, process.stderr))
    child.on("error", reject)
    child.on("close", (code) => resolve({ code, output }))
  })

const git = async (...args: string[]) => {
  const { code, output } = await capture("git", args)
  if (code !== 0) throw new Error(`git ${args.join(" ")} failed:\n${output}`)
  return output.trim()
}

const PROMPT = "workflows/review/prompt.md"

const replay = async (
  factoryDir: string,
  arm: Arm,
  { issue, ref, defects }: Case,
  run: number
): Promise<Run> => {
  console.log(`\n== ${arm}: #${issue} at ${ref}, run ${run}`)
  const { code, output } = await capture(
    process.execPath,
    [
      join(factoryDir, "bin/factory.mjs"),
      "--review",
      ref,
      "--issue",
      String(issue),
    ],
    { echo: true }
  )
  const branch = replayedBranch(output)
  const commits =
    branch === undefined
      ? []
      : (await git("log", "--format=%h %s", `${ref}..${branch}`))
          .split("\n")
          .filter(Boolean)
  return {
    arm,
    issue,
    ref,
    run,
    branch,
    commits,
    report: code === 0 ? output : `factory --review exited ${code}:\n${output}`,
    caught: Object.fromEntries(defects.map((d) => [d.id, null])),
  }
}

const runReplays = async (options: {
  cases: string
  baseline: string
  runs: number
  out: string
}) => {
  const cases = parseCases(await readFile(options.cases, "utf8"))
  const root = await git("rev-parse", "--show-toplevel")
  const baselinePrompt = await git("show", `${options.baseline}:${PROMPT}`)
  const candidatePrompt = (await readFile(join(root, PROMPT), "utf8")).trim()
  if (baselinePrompt === candidatePrompt) {
    throw new Error(
      `${PROMPT} is the same here as on ${options.baseline}: change it, or pick another --baseline.`
    )
  }
  const candidate = `${await git("rev-parse", "--short", "HEAD")}${
    (await git("status", "--porcelain", PROMPT)) === "" ? "" : "+uncommitted"
  }`

  // The baseline's factory, prompt and all, from a worktree that borrows
  // this checkout's dependencies.
  const scratch = await mkdtemp(join(tmpdir(), "factory-replay-"))
  const baselineDir = join(scratch, "baseline")
  await git("worktree", "add", "--detach", baselineDir, options.baseline)
  try {
    await symlink(join(root, "node_modules"), join(baselineDir, "node_modules"))
    const factoryDir = { baseline: baselineDir, candidate: root }
    const runs: Run[] = []
    // Alternate the prompts so drift over the session, such as a busy API,
    // falls on both.
    for (const c of cases) {
      for (let run = 1; run <= options.runs; run++) {
        for (const arm of ARMS) {
          runs.push(await replay(factoryDir[arm], arm, c, run))
        }
      }
    }
    const grades: Grades = {
      baseline: options.baseline,
      candidate,
      cases,
      runs,
    }
    await mkdir(options.out, { recursive: true })
    await writeFile(
      join(options.out, "grades.json"),
      `${JSON.stringify(grades, null, 2)}\n`
    )
    await writeFile(
      join(options.out, "review.md"),
      [
        `# Review replays: ${options.baseline} against ${candidate}`,
        "",
        "Grade each known defect in grades.json: true if the run's report or commits catch it, false if not. Then run `node scripts/replay-reviews.mts score` on grades.json.",
        "",
        ...runs.map((r) =>
          runSection(
            r,
            cases.find((c) => c.issue === r.issue && c.ref === r.ref)!.defects
          )
        ),
      ].join("\n")
    )
    console.log(`\nGrade the runs: ${join(options.out, "review.md")}`)
  } finally {
    await git("worktree", "remove", "--force", baselineDir)
    await rm(scratch, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      cases: { type: "string", default: "scripts/replay-cases.json" },
      baseline: { type: "string", default: "main" },
      runs: { type: "string", default: "2" },
      out: { type: "string" },
    },
  })
  const [command, file] = positionals
  try {
    if (command === "run") {
      const runs = Number(values.runs)
      if (!Number.isInteger(runs) || runs < 1) {
        throw new Error(
          `--runs takes a whole number of runs, got ${values.runs}.`
        )
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, "-")
      await runReplays({
        cases: values.cases,
        baseline: values.baseline,
        runs,
        out: values.out ?? join(".factory/logs", `replays-${stamp}`),
      })
    } else if (command === "score" && file !== undefined) {
      const grades = JSON.parse(await readFile(file, "utf8")) as Grades
      const score = scoreReplays(grades)
      console.log(scoreLines(score).join("\n"))
      if (!score.ships) process.exitCode = 1
    } else {
      throw new Error(
        "Usage: node scripts/replay-reviews.mts run [--cases <file>] [--baseline <rev>] [--runs <n>] [--out <dir>]\n       node scripts/replay-reviews.mts score <grades.json>"
      )
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
