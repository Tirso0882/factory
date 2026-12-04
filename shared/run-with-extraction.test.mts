import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import * as sandcastle from "@ai-hero/sandcastle"
import type { SandboxRunOptions, SandboxRunResult } from "@ai-hero/sandcastle"
import { z } from "zod"
import { ticketFailed } from "../ticket.mts"
import { agentFor } from "./agents.mts"
import { resolveFactory } from "./factory.mts"
import { fakeHost } from "./fake-host.mts"
import { TicketFailure } from "./failures.mts"
import { readAnswer, runWithExtraction } from "./run-with-extraction.mts"

const output = sandcastle.Output.object({
  tag: "answer",
  schema: z.object({ status: z.enum(["done", "blocked"]) }),
})

describe("readAnswer", () => {
  it("reads the last tag, after the example the agent quoted", async () => {
    const stdout =
      'Like <answer>{"status": "blocked"}</answer>, so:\n<answer>{"status": "done"}</answer>'

    const answer = await readAnswer(stdout, output)

    assert.deepEqual(answer, { ok: true, value: { status: "done" } })
  })

  it("reads JSON the agent fenced as a code block", async () => {
    const stdout = '<answer>\n```json\n{"status": "done"}\n```\n</answer>'

    const answer = await readAnswer(stdout, output)

    assert.deepEqual(answer, { ok: true, value: { status: "done" } })
  })

  it("says when there's no tag", async () => {
    const answer = await readAnswer("All done.", output)

    assert.match(!answer.ok ? answer.problem : "", /No <answer> tag/)
  })

  it("says when the tag isn't JSON", async () => {
    const answer = await readAnswer("<answer>done</answer>", output)

    assert.match(!answer.ok ? answer.problem : "", /Not JSON/)
  })

  it("says which field doesn't match, and what the agent sent", async () => {
    const answer = await readAnswer(
      '<answer>{"status": "finished"}</answer>',
      output
    )

    assert.match(!answer.ok ? answer.problem : "", /- status: /)
    assert.equal(!answer.ok && answer.raw, '{"status": "finished"}')
  })
})

const running = () => new AbortController().signal

/** A sandbox shell for agents that never hit API trouble, so never use it. */
const noShell = async () => ({ stdout: "", stderr: "no shell", exitCode: 1 })

/** A sandbox whose agent says each of `replies` in turn, in sessions s0, s1… */
const fakeBox = (replies: readonly string[]) => {
  const runs: SandboxRunOptions[] = []
  const box = {
    exec: noShell,
    run: async (options: SandboxRunOptions) => {
      const stdout = replies[runs.length] ?? ""
      const sessionId = `s${runs.length}`
      runs.push(options)
      return { iterations: [{ sessionId }], stdout, commits: [] }
    },
  }
  return { box, runs }
}

const extract = (box: ReturnType<typeof fakeBox>["box"]) =>
  runWithExtraction(box, {
    role: "the implementer",
    name: "implementer #1",
    agent: sandcastle.claudeCode("claude-haiku-5-5"),
    prompt: "Build it.",
    maxIterations: 3,
    output,
    extractionPrompt: "Answer in an <answer> tag.",
    retries: resolveFactory({}, fakeHost()).retries,
  })

describe("runWithExtraction", () => {
  it("asks for the answer in the work's session, and returns both", async () => {
    const { box, runs } = fakeBox([
      "Built it.",
      '<answer>{"status": "done"}</answer>',
    ])

    const result = await extract(box)

    assert.equal(result.stdout, "Built it.")
    assert.deepEqual(result.output, { status: "done" })
    assert.equal(runs[0]?.maxIterations, 3)
    assert.equal(runs[1]?.resumeSession, "s0")
    assert.equal(runs[1]?.prompt, "Answer in an <answer> tag.")
    assert.equal(runs[1]?.maxIterations, undefined)
  })

  it("returns the session its answer came from, for the host to resume", async () => {
    const { box } = fakeBox([
      "Built it.",
      "Done!",
      '<answer>{"status": "done"}</answer>',
    ])

    const result = await extract(box)

    assert.equal(result.session, "s2")
  })

  it("asks again in the bad answer's session, saying what was wrong", async () => {
    const { box, runs } = fakeBox([
      "Built it.",
      "Done!",
      '<answer>{"status": "done"}</answer>',
    ])

    const result = await extract(box)

    assert.deepEqual(result.output, { status: "done" })
    assert.equal(runs[2]?.resumeSession, "s1")
    assert.match(runs[2]?.prompt ?? "", /No <answer> tag/)
  })

  for (const { subtype, reason, stderr } of [
    {
      subtype: "error_max_turns",
      reason:
        "A session stopped at its turn cap: limits.maxTurns.implementer is 200.",
      stderr: undefined,
    },
    {
      subtype: "error_max_budget_usd",
      reason:
        "A session stopped at its spend cap: limits.maxBudgetUsd.implementer is 7.5.",
      stderr: undefined,
    },
    {
      subtype: "error_max_turns",
      reason:
        "A session stopped at its turn cap: limits.maxTurns.implementer is 200.",
      stderr: "Error: Reached max turns (200)",
    },
  ]) {
    it(`hands the ticket to a person, naming the cap, when a session ends with ${subtype}${stderr === undefined ? "" : " and a non-zero exit"}`, async () => {
      const factory = resolveFactory(
        {
          limits: {
            maxTurns: { implementer: 200 },
            maxBudgetUsd: { implementer: 7.5 },
          },
        },
        fakeHost()
      )
      const runs: SandboxRunOptions[] = []
      // Like Sandcastle: on a non-zero exit the run fails with Claude
      // Code's stderr; on exit 0 only if the agent's own parser reports an
      // error in the stream.
      const box = {
        exec: noShell,
        run: async (options: SandboxRunOptions) => {
          runs.push(options)
          const line = JSON.stringify({
            type: "result",
            subtype,
            is_error: true,
            num_turns: 201,
            total_cost_usd: 7.61,
            session_id: "s0",
          })
          const error = options.agent
            .parseStreamLine(line)
            .find((event) => event.type === "error")
          if (stderr !== undefined) {
            throw new Error(`claude-code exited with code 1:\n${stderr}`)
          }
          if (error)
            throw new Error(`claude-code reported an error:\n${error.message}`)
          return { iterations: [{ sessionId: "s0" }], stdout: "", commits: [] }
        },
      }

      const failure = await runWithExtraction(box, {
        role: "the implementer",
        name: "implementer #1",
        agent: agentFor(factory, "implementer"),
        prompt: "Build it.",
        output,
        extractionPrompt: "Answer in an <answer> tag.",
        retries: factory.retries,
      }).then(
        () => assert.fail("The run finished."),
        (error: unknown) => error
      )

      assert.equal(runs.length, 1)
      assert.deepEqual(
        ticketFailed(factory, failure, new AbortController(), running()),
        { status: "handed-off", reason }
      )
    })
  }

  it("hands the ticket to a person after three answers it can't read", async () => {
    const { box, runs } = fakeBox(["Built it.", "Done!", "Done!", "Done!"])

    await assert.rejects(
      extract(box),
      new TicketFailure("The factory couldn't read the implementer's answer.")
    )
    assert.equal(runs.length, 4)
  })
})

/** What one run of the troubled sandbox's agent does. */
type Step =
  | { fails: "api trouble"; sessions: readonly string[]; saved: boolean }
  | { finishes: string; session: string; complete: boolean }

const temp = async (name: string) =>
  realpath(await mkdtemp(join(tmpdir(), `factory-${name}-`)))

/**
 * A sandbox whose agent runs `steps` in turn. Its `exec` runs the command in
 * a real shell, in a sandbox repo with its own home, where a failed run
 * leaves its session the way Claude Code does.
 */
const troubledBox = async (steps: readonly Step[]) => {
  const repo = await temp("sandbox-repo")
  const home = await temp("sandbox-home")
  const runs: SandboxRunOptions[] = []
  const box = {
    exec: async (command: string, options?: { cwd?: string }) => {
      const done = spawnSync("sh", ["-c", command], {
        cwd: options?.cwd ?? repo,
        env: { ...process.env, HOME: home },
        encoding: "utf8",
      })
      return {
        stdout: done.stdout,
        stderr: done.stderr,
        exitCode: done.status ?? 1,
      }
    },
    run: async (options: SandboxRunOptions): Promise<SandboxRunResult> => {
      const step = steps[runs.length]
      runs.push(options)
      if (step === undefined) {
        return {
          iterations: [{ sessionId: `answer${runs.length}` }],
          stdout: '<answer>{"status": "done"}</answer>',
          commits: [],
        }
      }
      if ("finishes" in step) {
        return {
          iterations: [{ sessionId: step.session }],
          stdout: step.finishes,
          commits: [],
          ...(step.complete
            ? { completionSignal: "<promise>COMPLETE</promise>" }
            : {}),
        }
      }
      // Each iteration's session starts with Claude Code's init line.
      for (const session of step.sessions) {
        options.agent.parseStreamLine(
          JSON.stringify({
            type: "system",
            subtype: "init",
            session_id: session,
          })
        )
      }
      const failed = step.sessions.at(-1)
      if (step.saved && failed !== undefined) {
        const dir = join(
          home,
          ".claude/projects",
          repo.replaceAll(/[^a-zA-Z0-9]/g, "-")
        )
        await mkdir(dir, { recursive: true })
        await writeFile(
          join(dir, `${failed}.jsonl`),
          `${JSON.stringify({ type: "user", cwd: repo, text: "half done" })}\n`
        )
      }
      throw new Error(
        "claude-code exited with code 1:\nAPI Error: 529 Overloaded"
      )
    },
  }
  return { box, runs }
}

const resumable = async (
  box: Awaited<ReturnType<typeof troubledBox>>["box"]
) => {
  const agent = sandcastle.claudeCode("claude-haiku-5-5", {
    sessionStorage: { hostProjectsDir: await temp("host-projects") },
  })
  const result = await runWithExtraction(box, {
    role: "the implementer",
    name: "implementer #1",
    agent,
    prompt: "Build it.",
    maxIterations: 3,
    output,
    extractionPrompt: "Answer in an <answer> tag.",
    retries: { agentAttempts: 3, delayMs: 0 },
  })
  return { agent, result }
}

describe("runWithExtraction after API trouble", () => {
  it("resumes the failed session, brought to the host, telling the agent to carry on", async () => {
    const { box, runs } = await troubledBox([
      { fails: "api trouble", sessions: ["s1"], saved: true },
      { finishes: "Built it.", session: "s1", complete: true },
    ])

    const { agent, result } = await resumable(box)

    assert.equal(runs[1]?.resumeSession, "s1")
    assert.equal(runs[1]?.maxIterations, 1)
    assert.equal(runs[1]?.promptFile, undefined)
    assert.match(runs[1]?.prompt ?? "", /interrupted/)
    const host = await realpath(process.cwd())
    const saved = await agent.sessionStorage.readHostSession(host, "s1")
    assert.deepEqual(JSON.parse(saved ?? "null"), {
      type: "user",
      cwd: host,
      text: "half done",
    })
    assert.equal(runs[2]?.resumeSession, "s1")
    assert.deepEqual(result.output, { status: "done" })
  })

  it("runs the iterations left fresh once the resumed one ends without finishing", async () => {
    const { box, runs } = await troubledBox([
      { fails: "api trouble", sessions: ["s1", "s2"], saved: true },
      { finishes: "Halfway.", session: "s2", complete: false },
      { finishes: "Built it.", session: "s3", complete: true },
    ])

    await resumable(box)

    assert.equal(runs[1]?.resumeSession, "s2")
    assert.equal(runs[2]?.resumeSession, undefined)
    assert.equal(runs[2]?.prompt, "Build it.")
    assert.equal(runs[2]?.maxIterations, 1)
    assert.equal(runs[3]?.resumeSession, "s3")
  })

  it("resumes the session again when the resumed run hits API trouble too", async () => {
    const { box, runs } = await troubledBox([
      { fails: "api trouble", sessions: ["s1", "s2"], saved: true },
      { fails: "api trouble", sessions: ["s2"], saved: true },
      { finishes: "Halfway.", session: "s2", complete: false },
      { finishes: "Built it.", session: "s3", complete: true },
    ])

    const { result } = await resumable(box)

    assert.equal(runs[2]?.resumeSession, "s2")
    assert.equal(runs[2]?.maxIterations, 1)
    assert.equal(runs[3]?.resumeSession, undefined)
    assert.equal(runs[3]?.maxIterations, 1)
    assert.equal(result.stdout, "Halfway.Built it.")
  })

  it("starts over, as before, when the agent failed before starting a session", async () => {
    const { box, runs } = await troubledBox([
      { fails: "api trouble", sessions: [], saved: false },
      { finishes: "Built it.", session: "s1", complete: true },
    ])

    await resumable(box)

    assert.equal(runs[1]?.resumeSession, undefined)
    assert.equal(runs[1]?.prompt, "Build it.")
    assert.equal(runs[1]?.maxIterations, 3)
  })

  it("starts over, as before, when the failed session isn't in the sandbox", async () => {
    const { box, runs } = await troubledBox([
      { fails: "api trouble", sessions: ["s1", "s2"], saved: false },
      { finishes: "Built it.", session: "s3", complete: true },
    ])

    await resumable(box)

    assert.equal(runs[1]?.resumeSession, undefined)
    assert.equal(runs[1]?.prompt, "Build it.")
    assert.equal(runs[1]?.maxIterations, 3)
  })
})
