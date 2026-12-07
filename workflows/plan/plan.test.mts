import assert from "node:assert/strict"
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, beforeEach, describe, it } from "node:test"
import { resolveFactory } from "../../shared/factory.mts"
import { fakeHost } from "../../shared/fake-host.mts"
import type { Ticket } from "../../shared/tickets.mts"
import { followPlan, planSchema } from "./plan.mts"

const { names } = resolveFactory(
  { names: { readyLabel: "go", needsInfoLabel: "question" } },
  fakeHost()
)

const ticket = (number: number): Ticket => ({
  number,
  title: `Ticket ${number}`,
  branch: `factory/issue-${number}`,
  text: `#${number}`,
})

describe("the planner's plan", () => {
  it("reads the tickets to send back, each with its reason", () => {
    const plan = planSchema.parse(
      JSON.parse(
        '{"issues": [{"number": 57}], "sendBack": [{"number": 252, "reason": "Upgrading to Next 16 is your call."}]}'
      )
    )
    assert.deepEqual(plan, {
      issues: [{ number: 57 }],
      sendBack: [{ number: 252, reason: "Upgrading to Next 16 is your call." }],
    })
  })

  it("reads a plan that sends nothing back, as before", () => {
    const plan = planSchema.parse(
      JSON.parse('{"issues": [{"number": 42}, {"number": 57}]}')
    )
    assert.deepEqual(plan, {
      issues: [{ number: 42 }, { number: 57 }],
      sendBack: [],
    })
  })

  it("refuses a ticket sent back with no reason", () => {
    assert.throws(() =>
      planSchema.parse({ issues: [], sendBack: [{ number: 252 }] })
    )
    assert.throws(() =>
      planSchema.parse({ issues: [], sendBack: [{ number: 252, reason: "" }] })
    )
  })
})

describe("following the plan", () => {
  const dirs: string[] = []
  after(() =>
    dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }))
  )
  let log: string
  const path = process.env["PATH"]
  after(() => {
    process.env["PATH"] = path
  })

  // GitHub, faked at its edge: gh logs each call and what it read, and
  // answers nothing.
  beforeEach(() => {
    const bin = realpathSync(mkdtempSync(join(tmpdir(), "factory-plan-")))
    dirs.push(bin)
    log = join(bin, "calls.log")
    writeFileSync(log, "")
    writeFileSync(
      join(bin, "gh"),
      `#!/bin/sh\necho "gh $*" >> "${log}"\nif [ ! -t 0 ]; then cat >> "${log}"; echo >> "${log}"; fi\n`,
      { mode: 0o755 }
    )
    process.env["PATH"] = `${bin}:${path ?? ""}`
  })

  const calls = () => readFileSync(log, "utf8")

  it("sends a ticket back with its reason, swaps its labels, and doesn't build it", () => {
    const build = followPlan(names, [ticket(57), ticket(252)], {
      issues: [{ number: 57 }],
      sendBack: [{ number: 252, reason: "Upgrading to Next 16 is your call." }],
    })
    assert.deepEqual(
      build.map((t) => t.number),
      [57]
    )
    const said = calls()
    assert.match(said, /gh issue comment 252 /u)
    assert.match(said, /\*\*Why:\*\* Upgrading to Next 16 is your call\./u)
    assert.match(said, /gh api --method POST repos\/\S+\/issues\/252\/labels/u)
    assert.match(said, /\{"labels":\["question"\]\}/u)
    assert.match(
      said,
      /gh api --method DELETE repos\/\S+\/issues\/252\/labels\/go$/mu
    )
    assert.doesNotMatch(said, /\b57\b/u)
  })

  it("doesn't build a ticket the plan both chooses and sends back", () => {
    const build = followPlan(names, [ticket(42), ticket(57)], {
      issues: [{ number: 42 }, { number: 57 }],
      sendBack: [{ number: 57, reason: "Only a person can watch it." }],
    })
    assert.deepEqual(
      build.map((t) => t.number),
      [42]
    )
    assert.match(calls(), /gh issue comment 57 /u)
  })

  it("leaves alone an issue it sends back that isn't one of the tickets", () => {
    const build = followPlan(names, [ticket(42)], {
      issues: [{ number: 42 }],
      sendBack: [{ number: 7, reason: "Not planned here." }],
    })
    assert.deepEqual(
      build.map((t) => t.number),
      [42]
    )
    assert.equal(calls(), "")
  })

  it("builds what it chose when nothing is sent back, and calls no gh", () => {
    const build = followPlan(names, [ticket(42), ticket(57), ticket(60)], {
      issues: [{ number: 42 }, { number: 60 }],
      sendBack: [],
    })
    assert.deepEqual(
      build.map((t) => t.number),
      [42, 60]
    )
    assert.equal(calls(), "")
  })
})
