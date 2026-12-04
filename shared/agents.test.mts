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
