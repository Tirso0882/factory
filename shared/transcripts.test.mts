import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, describe, it } from "node:test"
import { keepTranscripts } from "./transcripts.mts"

const scratch = mkdtempSync(join(tmpdir(), "transcripts-test-"))
after(() => rmSync(scratch, { recursive: true, force: true }))

let boxes = 0

/** A sandbox whose private home holds `files`, as Claude Code writes them
 *  in a project's folder: `<id>.jsonl` for a session, and
 *  `<id>/subagents/agent-<n>.jsonl` for its subagents. Each command runs in
 *  a real `sh`. */
const fakeSandbox = (files: Record<string, string>) => {
  const home = join(scratch, `home-${++boxes}`)
  const project = join(home, ".claude/projects/-work-goods")
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(project, path)), { recursive: true })
    writeFileSync(join(project, path), text)
  }
  return {
    exec: (command: string) =>
      new Promise<{ exitCode: number; stdout: string; stderr: string }>(
        (resolve) => {
          execFile(
            "sh",
            ["-c", command],
            { env: { ...process.env, HOME: home } },
            (error, stdout, stderr) =>
              resolve({
                exitCode: error === null ? 0 : Number(error.code ?? 1),
                stdout,
                stderr,
              })
          )
        }
      ),
  }
}

const freshLogDir = () => {
  const dir = join(scratch, `logs-${++boxes}`)
  mkdirSync(dir)
  return dir
}

const transcript = '{"type":"user"}\n{"type":"assistant"}\n'

describe("keepTranscripts", () => {
  it("copies an aborted session's transcript into the logs, named for the branch and the role", async () => {
    const logDir = freshLogDir()
    await keepTranscripts(
      fakeSandbox({ "aaaa-1111.jsonl": transcript }),
      [{ subject: "#42", role: "reviewer", id: "aaaa-1111" }],
      logDir,
      "factory/issue-42"
    )
    assert.deepEqual(readdirSync(logDir), [
      "factory-issue-42-reviewer-aaaa-1111.jsonl",
    ])
    assert.equal(
      readFileSync(
        join(logDir, "factory-issue-42-reviewer-aaaa-1111.jsonl"),
        "utf8"
      ),
      transcript
    )
  })

  it("copies the transcripts of an aborted session's subagents with it", async () => {
    const logDir = freshLogDir()
    await keepTranscripts(
      fakeSandbox({
        "aaaa-1111.jsonl": transcript,
        "aaaa-1111/subagents/agent-a1.jsonl": '{"type":"subagent"}\n',
      }),
      [{ subject: "#42", role: "implementer", id: "aaaa-1111" }],
      logDir,
      "factory/issue-42"
    )
    assert.deepEqual(readdirSync(logDir).sort(), [
      "factory-issue-42-implementer-aaaa-1111-agent-a1.jsonl",
      "factory-issue-42-implementer-aaaa-1111.jsonl",
    ])
    assert.equal(
      readFileSync(
        join(logDir, "factory-issue-42-implementer-aaaa-1111-agent-a1.jsonl"),
        "utf8"
      ),
      '{"type":"subagent"}\n'
    )
  })

  it("leaves a session that ended normally to Sandcastle's capture", async () => {
    const logDir = freshLogDir()
    await keepTranscripts(
      fakeSandbox({
        "aaaa-1111.jsonl": transcript,
        "bbbb-2222.jsonl": transcript,
      }),
      [
        {
          subject: "#42",
          role: "implementer",
          id: "aaaa-1111",
          costUsd: 1.25,
          turns: 12,
          models: ["claude-opus-5-5"],
        },
        { subject: "#42", role: "reviewer", id: "bbbb-2222" },
      ],
      logDir,
      "factory/issue-42"
    )
    assert.deepEqual(readdirSync(logDir), [
      "factory-issue-42-reviewer-bbbb-2222.jsonl",
    ])
  })

  it("keeps a session whose result line reports an error, which Sandcastle doesn't capture", async () => {
    const logDir = freshLogDir()
    await keepTranscripts(
      fakeSandbox({ "cccc-3333.jsonl": transcript }),
      [
        {
          subject: "#110",
          role: "reviewer",
          id: "cccc-3333",
          costUsd: 0.23,
          turns: 3,
          failed: true,
        },
      ],
      logDir,
      "factory/issue-110"
    )
    assert.deepEqual(readdirSync(logDir), [
      "factory-issue-110-reviewer-cccc-3333.jsonl",
    ])
  })

  it("logs a copy that fails, and still copies the rest", async (t) => {
    const errors = t.mock.method(console, "error", () => {})
    const logDir = freshLogDir()
    await keepTranscripts(
      fakeSandbox({ "bbbb-2222.jsonl": transcript }),
      [
        { subject: "#42", role: "implementer", id: "aaaa-1111" },
        { subject: "#42", role: "reviewer", id: "bbbb-2222" },
      ],
      logDir,
      "factory/issue-42"
    )
    assert.deepEqual(readdirSync(logDir), [
      "factory-issue-42-reviewer-bbbb-2222.jsonl",
    ])
    assert.equal(errors.mock.callCount(), 1)
    assert.equal(
      errors.mock.calls[0]?.arguments[0],
      "  Couldn't keep the transcript of the implementer's session aaaa-1111:"
    )
    assert.match(
      String(errors.mock.calls[0]?.arguments[1]),
      /no transcript for it in the sandbox's home/
    )
  })

  it("logs a sandbox that can't run the copy rather than throwing", async (t) => {
    const errors = t.mock.method(console, "error", () => {})
    await keepTranscripts(
      {
        exec: () => Promise.reject(new Error("the sandbox is gone")),
      },
      [{ subject: "#42", role: "reviewer", id: "bbbb-2222" }],
      freshLogDir(),
      "factory/issue-42"
    )
    assert.match(
      String(errors.mock.calls[0]?.arguments[1]),
      /the sandbox is gone/
    )
  })
})
