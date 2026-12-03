import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, it } from "node:test"
import { keepTranscripts } from "./transcripts.mts"

const scratch = mkdtempSync(join(tmpdir(), "transcripts-test-"))
after(() => rmSync(scratch, { recursive: true, force: true }))

let boxes = 0

/** A sandbox whose private home holds `sessions`, as Claude Code writes them:
 *  one JSONL file per session id. Each command runs in a real `sh`. */
const fakeSandbox = (sessions: Record<string, string>) => {
  const home = join(scratch, `home-${++boxes}`)
  const project = join(home, ".claude/projects/-work-goods")
  mkdirSync(project, { recursive: true })
  for (const [id, text] of Object.entries(sessions)) {
    writeFileSync(join(project, `${id}.jsonl`), text)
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
      fakeSandbox({ "aaaa-1111": transcript }),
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

  it("leaves a session that ended normally to Sandcastle's capture", async () => {
    const logDir = freshLogDir()
    await keepTranscripts(
      fakeSandbox({ "aaaa-1111": transcript, "bbbb-2222": transcript }),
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

  it("logs a copy that fails, and still copies the rest", async (t) => {
    const errors = t.mock.method(console, "error", () => {})
    const logDir = freshLogDir()
    await keepTranscripts(
      fakeSandbox({ "bbbb-2222": transcript }),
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
      /no transcript for session aaaa-1111 in the sandbox's home/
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
