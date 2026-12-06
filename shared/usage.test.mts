import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createUsage, sessionLogging } from "./usage.mts"

// Lines as `claude --print --output-format stream-json` writes them, cut down
// to the fields the factory reads.
const init = (session: string) =>
  JSON.stringify({ type: "system", subtype: "init", session_id: session })
const assistant = JSON.stringify({
  type: "assistant",
  message: { content: [{ type: "text", text: "Done." }] },
})
const result = (session: string, cost: number, turns: number) =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    num_turns: turns,
    result: "Done.",
    session_id: session,
    total_cost_usd: cost,
    modelUsage: {
      "claude-opus-5-5": {
        inputTokens: 1200,
        outputTokens: 300,
        costUSD: cost,
      },
    },
  })

const raw = (line: string) => ({
  type: "raw" as const,
  line,
  iteration: 1,
  timestamp: new Date(0),
})

const feed = (
  record: (event: ReturnType<typeof raw>) => void,
  lines: string[]
) => {
  for (const line of lines) record(raw(line))
}

describe("usage", () => {
  it("reads a session's cost, turns and models from its result line", () => {
    const usage = createUsage(() => {})
    feed(usage.record("#42", "implementer", "implementer #42"), [
      init("a"),
      assistant,
      result("a", 1.25, 12),
    ])
    assert.deepEqual(usage.sessions(), [
      {
        subject: "#42",
        role: "implementer",
        id: "a",
        costUsd: 1.25,
        turns: 12,
        tokens: 1500,
        models: ["claude-opus-5-5"],
      },
    ])
  })

  it("counts every model's tokens, cached ones too", () => {
    const usage = createUsage(() => {})
    feed(usage.record("#42", "reviewer", "reviewer #42"), [
      init("a"),
      JSON.stringify({
        type: "result",
        num_turns: 30,
        total_cost_usd: 1.33,
        modelUsage: {
          "claude-opus-5-5": {
            inputTokens: 40,
            outputTokens: 9000,
            cacheReadInputTokens: 1200000,
            cacheCreationInputTokens: 150000,
            costUSD: 1.2,
          },
          "claude-haiku-5-5": {
            inputTokens: 2000,
            outputTokens: 500,
            cacheReadInputTokens: 30000,
            cacheCreationInputTokens: 0,
            costUSD: 0.13,
          },
        },
      }),
    ])
    assert.equal(usage.sessions()[0]?.tokens, 1391540)
  })

  it("leaves a session killed before its result line unknown", () => {
    const usage = createUsage(() => {})
    feed(usage.record("#42", "reviewer", "reviewer #42"), [
      init("b"),
      assistant,
    ])
    assert.deepEqual(usage.sessions(), [
      { subject: "#42", role: "reviewer", id: "b" },
    ])
  })

  it("marks a session whose result line reports an error, such as the subscription's limit", () => {
    const usage = createUsage(() => {})
    feed(usage.record("#42", "reviewer", "reviewer #42"), [
      init("a"),
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: true,
        api_error_status: 429,
        num_turns: 3,
        result: "You've hit your 5-hour limit · resets 9pm (Europe/Warsaw)",
        session_id: "a",
        total_cost_usd: 0.23,
        modelUsage: {},
      }),
    ])
    assert.deepEqual(usage.sessions(), [
      {
        subject: "#42",
        role: "reviewer",
        id: "a",
        costUsd: 0.23,
        turns: 3,
        tokens: 0,
        models: [],
        failed: true,
      },
    ])
  })

  it("clears the error mark when a resumed session ends normally", () => {
    const usage = createUsage(() => {})
    const record = usage.record("#42", "implementer", "implementer #42")
    feed(record, [
      init("a"),
      JSON.stringify({
        type: "result",
        is_error: true,
        num_turns: 2,
        total_cost_usd: 0.1,
      }),
    ])
    feed(record, [init("a"), result("a", 0.4, 5)])
    assert.equal(usage.sessions()[0]?.failed, undefined)
  })

  it("counts a resumed session's cost once, at its last totals, and adds its turns", () => {
    const usage = createUsage(() => {})
    // The answer run resumes the work's session. Its result line's cost
    // counts the work's calls again, but its turns are only its own, as a
    // reviewer's log had them: 19 turns, then 1.
    const record = usage.record("#42", "implementer", "implementer #42")
    feed(record, [init("a"), result("a", 1.25, 19)])
    feed(record, [init("c"), result("c", 0.5, 4)])
    feed(record, [init("a"), result("a", 1.4, 1)])
    assert.deepEqual(
      usage
        .sessions()
        .map(({ id, costUsd, turns }) => ({ id, costUsd, turns })),
      [
        { id: "a", costUsd: 1.4, turns: 20 },
        { id: "c", costUsd: 0.5, turns: 4 },
      ]
    )
  })

  it("logs each rate limit event with the session's name and keeps the last", () => {
    const logged: string[] = []
    const usage = createUsage((line) => logged.push(line))
    const rateLimit = (status: string, utilization: number) =>
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: { status, resetsAt: 1796310000, utilization },
        uuid: "u",
        session_id: "a",
      })
    feed(usage.record("#42", "implementer", "implementer #42"), [
      init("a"),
      rateLimit("allowed", 0.5),
      rateLimit("allowed_warning", 0.82),
      result("a", 1.25, 12),
    ])
    assert.deepEqual(logged, [
      "  implementer #42: rate limit allowed, utilization 0.5, resets at 2026-12-03 15:00 UTC",
      "  implementer #42: rate limit allowed_warning, utilization 0.82, resets at 2026-12-03 15:00 UTC",
    ])
    assert.deepEqual(usage.sessions()[0]?.rateLimit, {
      status: "allowed_warning",
      utilization: 0.82,
      resetsAt: 1796310000,
    })
  })

  it("reads the utilization of the window nearest its limit", () => {
    const logged: string[] = []
    const usage = createUsage((line) => logged.push(line))
    // As `claude --print` sent it on a real run, the windows' figures nested.
    feed(usage.record("#42", "implementer", "implementer #42"), [
      init("a"),
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: {
          status: "allowed",
          resetsAt: 1796429400,
          rateLimitType: "five_hour",
          unifiedWindows: {
            five_hour: {
              utilization: 0.17,
              resetsAt: 1796429400,
              status: "allowed",
            },
            seven_day: {
              utilization: 0.64,
              resetsAt: 1796846400,
              status: "allowed",
            },
          },
        },
      }),
    ])
    assert.deepEqual(usage.sessions()[0]?.rateLimit, {
      status: "allowed",
      utilization: 0.64,
      resetsAt: 1796846400,
    })
    assert.deepEqual(logged, [
      "  implementer #42: rate limit allowed, utilization 0.64, resets at 2026-12-09 20:00 UTC",
    ])
  })

  it("logs a rate limit event without utilization or reset time", () => {
    const logged: string[] = []
    const usage = createUsage((line) => logged.push(line))
    feed(usage.record("run", "planner", "planner"), [
      init("p"),
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: { status: "allowed" },
      }),
    ])
    assert.deepEqual(logged, ["  planner: rate limit allowed"])
  })

  it("sums cost and turns per ticket, per role and for the run", () => {
    const usage = createUsage(() => {})
    feed(usage.record("run", "planner", "planner"), [
      init("p"),
      result("p", 0.1, 2),
    ])
    feed(usage.record("#42", "implementer", "implementer #42"), [
      init("a"),
      result("a", 1.25, 12),
    ])
    feed(usage.record("#42", "reviewer", "reviewer #42"), [
      init("b"),
      result("b", 0.5, 6),
    ])
    feed(usage.record("#43", "implementer", "implementer #43"), [
      init("c"),
      result("c", 2, 20),
    ])
    assert.deepEqual(usage.summary(), [
      "  Usage, as Claude Code estimates it:",
      "    run: $0.10, 2 turns",
      "    #42: $1.75, 18 turns",
      "    #43: $2.00, 20 turns",
      "    planner: $0.10, 2 turns",
      "    implementer: $3.25, 32 turns",
      "    reviewer: $0.50, 6 turns",
      "    Total: $3.85, 40 turns",
    ])
  })

  it("reports a session with no result line as unknown, not as zero", () => {
    const usage = createUsage(() => {})
    feed(usage.record("#42", "implementer", "implementer #42"), [
      init("a"),
      result("a", 1.25, 12),
    ])
    feed(usage.record("#42", "reviewer", "reviewer #42"), [
      init("b"),
      assistant,
    ])
    assert.deepEqual(usage.summary(), [
      "  Usage, as Claude Code estimates it:",
      "    #42: $1.25, 12 turns, and 1 session unknown",
      "    implementer: $1.25, 12 turns",
      "    reviewer: unknown (1 session)",
      "    Total: $1.25, 12 turns, and 1 session unknown",
    ])
  })

  it("puts the last rate limit seen in the summary", () => {
    const usage = createUsage(() => {})
    const rateLimit = (utilization: number) =>
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: { status: "allowed", utilization },
      })
    feed(usage.record("#42", "implementer", "implementer #42"), [
      init("a"),
      rateLimit(0.4),
      result("a", 1, 1),
    ])
    feed(usage.record("#42", "reviewer", "reviewer #42"), [
      init("b"),
      rateLimit(0.6),
      result("b", 1, 1),
    ])
    assert.equal(
      usage.summary().at(-1),
      "    Last seen: rate limit allowed, utilization 0.6"
    )
  })

  it("has no summary when no session ran", () => {
    assert.deepEqual(createUsage(() => {}).summary(), [])
  })

  it("leaves a session unknown when its resumed run was killed", () => {
    const usage = createUsage(() => {})
    const record = usage.record("#42", "implementer", "implementer #42")
    feed(record, [init("a"), result("a", 1.25, 12)])
    feed(record, [init("a"), assistant])
    assert.deepEqual(usage.sessions(), [
      { subject: "#42", role: "implementer", id: "a" },
    ])
  })
})

describe("sessionLogging", () => {
  it("turns on raw stream lines in the session's log file", () => {
    const logging = sessionLogging(
      "/work/goods/.factory/logs",
      "factory/issue-42",
      "reviewer #42",
      "#42",
      "reviewer"
    )
    assert.equal(
      logging.path,
      "/work/goods/.factory/logs/factory-issue-42-reviewer--42.log"
    )
    assert.equal(logging.verbose, true)
  })
})
