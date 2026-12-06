import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"
import type { SandboxRunOptions } from "@ai-hero/sandcastle"
import { resolveFactory } from "../../shared/factory.mts"
import { fakeHost } from "../../shared/fake-host.mts"
import { writePullRequest } from "./publish.mts"

const factory = resolveFactory(
  {
    models: { prWriter: { model: "claude-haiku-5-5" } },
    instructions: { publish: "Name the migration in the summary." },
  },
  fakeHost()
)

const TICKET = {
  number: 7,
  title: "An order stores its total",
  branch: "factory/issue-7",
  text: "# #7: An order stores its total",
}

const RESULTS = [
  { name: "typecheck", exitCode: 0, output: "" },
  { name: "test", exitCode: 0, output: "# pass 12\n# fail 0" },
]

const DRAFT =
  '<pull-request>{"title": "feat(orders): store the total", "body": "## Summary"}</pull-request>'

/** A sandbox whose agent says each of `replies` in turn, in sessions s1, s2… */
const fakeBox = (replies: readonly string[]) => {
  const runs: SandboxRunOptions[] = []
  const box = {
    // Its agent never hits API trouble, so never uses the sandbox's shell.
    exec: async () => ({ stdout: "", stderr: "no shell", exitCode: 1 }),
    run: async (options: SandboxRunOptions) => {
      const stdout = replies[runs.length] ?? ""
      runs.push(options)
      return {
        iterations: [{ sessionId: `s${runs.length}` }],
        stdout,
        commits: [],
      }
    },
  }
  return { box, runs }
}

const write = (box: ReturnType<typeof fakeBox>["box"]) =>
  writePullRequest(
    factory,
    box,
    TICKET,
    "reviewer-session",
    RESULTS,
    new AbortController().signal
  )

describe("writePullRequest", () => {
  it("asks the reviewer's session for the pull request, with the host's check results", async () => {
    const { box, runs } = fakeBox(["Written.", DRAFT])

    const draft = await write(box)

    assert.deepEqual(draft, {
      title: "feat(orders): store the total",
      body: "## Summary",
    })
    assert.equal(runs.length, 2)
    const [request, answer] = runs
    assert.equal(request?.resumeSession, "reviewer-session")
    assert.match(request?.promptFile ?? "", /workflows\/publish\/prompt\.md$/u)
    assert.match(
      String(request?.promptArgs?.["CHECK_RESULTS"]),
      /## test: exit 0\n\n# pass 12\n# fail 0/u
    )
    assert.match(
      String(request?.promptArgs?.["INSTRUCTIONS"]),
      /Name the migration in the summary\./u
    )
    assert.equal(answer?.resumeSession, "s1")
    assert.match(answer?.prompt ?? "", /<pull-request>/u)
  })

  it("runs on the reviewer's model, whatever models.prWriter says", async () => {
    const { box, runs } = fakeBox(["Written.", DRAFT])

    await write(box)

    const command = runs[0]!.agent.buildPrintCommand({
      prompt: "Write it.",
      dangerouslySkipPermissions: true,
    }).command
    assert.match(command, /claude-opus-5-5/u)
    assert.doesNotMatch(command, /claude-haiku-5-5/u)
  })

  it("asks again in the same session for an answer it can't read", async () => {
    const { box, runs } = fakeBox([
      "Written.",
      '<pull-request>{"title": "feat: store the total"}</pull-request>',
      DRAFT,
    ])

    const draft = await write(box)

    assert.equal(draft.title, "feat(orders): store the total")
    assert.equal(runs[2]?.resumeSession, "s2")
    assert.match(runs[2]?.prompt ?? "", /- body: /u)
  })
})

describe("the pull request prompt", () => {
  it("leaves the findings the report left unfixed to the host, which lists them once", () => {
    const prompt = readFileSync(join(import.meta.dirname, "prompt.md"), "utf8")
    assert.match(
      prompt,
      /Don't list the findings your report left unfixed: the host adds them/u
    )
  })
})
