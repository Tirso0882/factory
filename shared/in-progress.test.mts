import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { resolveFactory } from "./factory.mts"
import { fakeHost } from "./fake-host.mts"
import {
  LABEL_EVENTS_JQ,
  claimOn,
  claimNote,
  parseLabelEvents,
} from "./in-progress.mts"

const factory = resolveFactory(
  { timeouts: { ticketMs: 3_600_000 } },
  fakeHost()
)
const LABEL = "factory:in-progress"
const NOW = Date.parse("2026-11-28T12:00:00Z")
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()

describe("claimOn", () => {
  it("finds a ticket without the label free", () => {
    assert.deepEqual(
      claimOn(
        factory,
        ["ready-for-agent"],
        [{ label: LABEL, at: ago(5) }],
        NOW
      ),
      { status: "free" }
    )
  })

  it("finds a ticket labelled within timeouts.ticketMs taken", () => {
    assert.deepEqual(
      claimOn(
        factory,
        ["ready-for-agent", LABEL],
        [{ label: LABEL, at: ago(5) }],
        NOW
      ),
      { status: "taken", since: NOW - 5 * 60_000 }
    )
  })

  it("finds a label added more than timeouts.ticketMs ago stale", () => {
    assert.deepEqual(
      claimOn(factory, [LABEL], [{ label: LABEL, at: ago(61) }], NOW),
      { status: "stale", since: NOW - 61 * 60_000 }
    )
  })

  it("dates the label by the last time it was added", () => {
    const events = [
      { label: LABEL, at: ago(300) },
      { label: "ready-for-agent", at: ago(1) },
      { label: LABEL, at: ago(10) },
    ]
    assert.equal(claimOn(factory, [LABEL], events, NOW).status, "taken")
  })

  it("finds a label with no record of when it was added stale", () => {
    assert.deepEqual(claimOn(factory, [LABEL], [], NOW), { status: "stale" })
  })

  it("reads the label's name from the config's names", () => {
    const custom = resolveFactory(
      { names: { inProgressLabel: "busy" } },
      fakeHost()
    )
    assert.equal(
      claimOn(custom, [LABEL], [{ label: LABEL, at: ago(1) }], NOW).status,
      "free"
    )
    assert.equal(
      claimOn(custom, ["busy"], [{ label: "busy", at: ago(1) }], NOW).status,
      "taken"
    )
  })
})

describe("claimNote", () => {
  it("says it skipped a taken ticket, and since when a run is on it", () => {
    assert.equal(
      claimNote(factory, { status: "taken", since: NOW - 5 * 60_000 }, NOW),
      "skipped: another factory run is on it, labelled factory:in-progress 5 minutes ago"
    )
  })

  it("says it found a stale label, its age and the limit", () => {
    assert.equal(
      claimNote(factory, { status: "stale", since: NOW - 61 * 60_000 }, NOW),
      "found a stale factory:in-progress label, added 61 minutes ago, past the 1-hour limit: treating it as free"
    )
  })

  it("says it found a stale label it can't date", () => {
    assert.equal(
      claimNote(factory, { status: "stale" }, NOW),
      "found a stale factory:in-progress label, with no record of when it was added: treating it as free"
    )
  })
})

describe("parseLabelEvents", () => {
  it("reads one event a line, as LABEL_EVENTS_JQ prints them", () => {
    assert.match(LABEL_EVENTS_JQ, /labeled/)
    assert.deepEqual(
      parseLabelEvents(
        "2026-11-28T11:00:00Z factory:in-progress\n\n2026-11-28T11:30:00Z needs info\n"
      ),
      [
        { label: "factory:in-progress", at: "2026-11-28T11:00:00Z" },
        { label: "needs info", at: "2026-11-28T11:30:00Z" },
      ]
    )
  })
})
