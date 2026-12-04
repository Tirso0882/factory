import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { limitStop } from "./limit-stop.mts"
import type { RateLimit } from "./usage.mts"

// The rate limit events a run's sessions saw, as data: each test moves the
// last one on as its sessions would.
const run = (stopAt: number | undefined) => {
  let last: RateLimit | undefined
  const gate = limitStop(stopAt, () => last)
  return {
    gate,
    sees: (utilization: number) => {
      last = { status: "allowed", utilization, resetsAt: 1796310000 }
    },
  }
}

describe("limitStop", () => {
  it("stops starting tickets and pull requests once usage passes the setting", () => {
    const { gate, sees } = run(0.8)
    assert.equal(gate.mayStart("#1"), true)
    sees(0.5)
    assert.equal(gate.mayStart("#2"), true)
    sees(0.85)
    assert.equal(gate.mayStart("#3"), false)
    assert.equal(gate.mayStart("PR #7"), false)
    assert.deepEqual(gate.summary(), [
      "  ■ Stopped starting work: the subscription's usage reached 0.85, past limits.stopAtLimitUsage 0.8. It resets at 2026-12-03 15:00 UTC.",
      "  ○ #3: left untouched",
      "  ○ PR #7: left untouched",
    ])
  })

  it("stays stopped when a later event shows less usage", () => {
    const { gate, sees } = run(0.8)
    sees(0.9)
    assert.equal(gate.mayStart("#3"), false)
    sees(0.1)
    assert.equal(gate.mayStart("#4"), false)
  })

  it("lists a ticket held in two waves once", () => {
    const { gate, sees } = run(0.8)
    sees(0.9)
    gate.mayStart("#3")
    gate.mayStart("PR #7")
    gate.mayStart("#3")
    assert.deepEqual(gate.summary().slice(1), [
      "  ○ #3: left untouched",
      "  ○ PR #7: left untouched",
    ])
  })

  it("starts everything while usage stays at or under the setting", () => {
    const { gate, sees } = run(0.8)
    sees(0.8)
    assert.equal(gate.mayStart("#1"), true)
    assert.equal(gate.mayStart("PR #7"), true)
    assert.deepEqual(gate.summary(), [])
  })

  it("never stops a run that doesn't set it", () => {
    const { gate, sees } = run(undefined)
    sees(0.99)
    assert.equal(gate.mayStart("#1"), true)
    assert.deepEqual(gate.summary(), [])
  })

  it("starts work when no event carried a utilization", () => {
    let last: RateLimit | undefined = { status: "allowed" }
    const gate = limitStop(0, () => last)
    assert.equal(gate.mayStart("#1"), true)
    last = { status: "allowed", utilization: 0.01 }
    assert.equal(gate.mayStart("#2"), false)
    assert.deepEqual(gate.summary(), [
      "  ■ Stopped starting work: the subscription's usage reached 0.01, past limits.stopAtLimitUsage 0.",
      "  ○ #2: left untouched",
    ])
  })
})
