import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { agentFor } from "./agents.mts"
import { resolveFactory } from "./factory.mts"
import { fakeHost } from "./fake-host.mts"

const printCommand = (agent: ReturnType<typeof agentFor>) =>
  agent.buildPrintCommand({
    prompt: "Build it.",
    dangerouslySkipPermissions: true,
  }).command

describe("agentFor", () => {
  const factory = resolveFactory(
    {
      limits: {
        maxTurns: { implementer: 200, reviewer: 40 },
        maxBudgetUsd: { implementer: 7.5 },
      },
    },
    fakeHost()
  )

  it("caps a role's sessions at its turns and spend", () => {
    const command = printCommand(agentFor(factory, "implementer"))
    assert.match(command, / --max-turns 200\b/)
    assert.match(command, / --max-budget-usd 7\.5(?!\d)/)
  })

  it("caps only what the config sets for that role", () => {
    const command = printCommand(agentFor(factory, "reviewer"))
    assert.match(command, / --max-turns 40\b/)
    assert.doesNotMatch(command, /--max-budget-usd/)
  })

  it("leaves a role the config doesn't cap uncapped", () => {
    const command = printCommand(agentFor(factory, "prWriter"))
    assert.doesNotMatch(command, /--max-turns|--max-budget-usd/)
  })
})

// The tools Claude Code's `--settings` denies the agent.
const deniedTools = (agent: ReturnType<typeof agentFor>) => {
  const match = / '--settings' '(\{.*\})'/.exec(printCommand(agent))
  assert.ok(match, "the command passes no --settings")
  const settings: unknown = JSON.parse(match[1]!.replaceAll(`'\\''`, "'"))
  return (settings as { permissions: { deny: string[] } }).permissions.deny
}

describe("the tools an agent is denied", () => {
  const factory = resolveFactory({}, fakeHost())

  it("denies the planner the web, notebooks and editing files", () => {
    assert.deepEqual(deniedTools(agentFor(factory, "planner")), [
      "WebFetch",
      "WebSearch",
      "NotebookEdit",
      "Edit",
      "Write",
    ])
  })

  for (const role of [
    "implementer",
    "reviewer",
    "reviewAddresser",
    "branchUpdater",
    "prWriter",
    "preflight",
  ] as const) {
    it(`denies the ${role} the web and notebooks`, () => {
      assert.deepEqual(deniedTools(agentFor(factory, role)), [
        "WebFetch",
        "WebSearch",
        "NotebookEdit",
      ])
    })
  }

  it("denies them whatever the config sets for the role", () => {
    const configured = resolveFactory(
      {
        models: { planner: { model: "claude-sonnet-5-5", effort: "low" } },
        limits: { maxTurns: { planner: 10 }, maxBudgetUsd: { planner: 1 } },
      },
      fakeHost()
    )
    assert.deepEqual(deniedTools(agentFor(configured, "planner")), [
      "WebFetch",
      "WebSearch",
      "NotebookEdit",
      "Edit",
      "Write",
    ])
  })
})

describe("the model an agent's subagents run on", () => {
  for (const role of [
    "planner",
    "implementer",
    "reviewer",
    "reviewAddresser",
    "branchUpdater",
    "prWriter",
    "preflight",
  ] as const) {
    it(`runs the ${role}'s subagents on Sonnet by default`, () => {
      const agent = agentFor(resolveFactory({}, fakeHost()), role)
      assert.equal(agent.env["CLAUDE_CODE_SUBAGENT_MODEL"], "claude-sonnet-5-5")
    })
  }

  it("runs them on the model the config sets", () => {
    const factory = resolveFactory(
      { models: { subagent: "claude-haiku-5-5" } },
      fakeHost()
    )
    const agent = agentFor(factory, "implementer")
    assert.equal(agent.env["CLAUDE_CODE_SUBAGENT_MODEL"], "claude-haiku-5-5")
  })
})
