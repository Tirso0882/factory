import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { resolveFactory } from "./shared/factory.mts"
import { fakeHost } from "./shared/fake-host.mts"
import { ticketFailed } from "./ticket.mts"

const factory = resolveFactory({}, fakeHost())
const running = () => new AbortController().signal

describe("ticketFailed", () => {
  it("stops the run at the subscription limit and keeps the ticket for the next run", () => {
    const stop = new AbortController()
    const outcome = ticketFailed(
      factory,
      new Error("You've hit your 5-hour limit · resets 3pm (Europe/Madrid)"),
      stop,
      running()
    )
    assert.deepEqual(outcome, {
      status: "interrupted",
      reason:
        "Error: You've hit your 5-hour limit · resets 3pm (Europe/Madrid)",
    })
    assert.equal(
      (stop.signal.reason as Error).message,
      "The subscription limit was reached. It resets 3pm (Europe/Madrid): run the factory again then."
    )
  })

  it("hands a ticket's own failure to a person and lets the run go on", () => {
    const stop = new AbortController()
    const outcome = ticketFailed(
      factory,
      new Error("Tests failed: 3 of 120"),
      stop,
      running()
    )
    assert.deepEqual(outcome, {
      status: "handed-off",
      reason:
        "The factory hit an unexpected error. Its log on the factory host has the details.",
    })
    assert.equal(stop.signal.aborted, false)
  })
})
