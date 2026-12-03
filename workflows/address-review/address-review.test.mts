import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { resolveFactory } from "../../shared/factory.mts"
import { fakeHost } from "../../shared/fake-host.mts"
import { addressFailed } from "./address-review.mts"

const factory = resolveFactory({}, fakeHost())
const running = () => new AbortController().signal

describe("addressFailed", () => {
  it("stops the run at the subscription limit and keeps the pull request ready for the next run", () => {
    const stop = new AbortController()
    const outcome = addressFailed(
      factory,
      new Error("You've hit your session limit · resets 11am"),
      stop,
      running(),
      { labelRemoved: false }
    )
    assert.deepEqual(outcome, {
      status: "interrupted",
      reason: "Error: You've hit your session limit · resets 11am",
    })
    assert.equal(
      (stop.signal.reason as Error).message,
      "The subscription limit was reached. It resets 11am: run the factory again then."
    )
  })

  it("tells a pull request whose label is already off that the run stopped before CI finished", () => {
    const stop = new AbortController()
    const outcome = addressFailed(
      factory,
      new Error("You've hit your session limit · resets 11am"),
      stop,
      running(),
      { labelRemoved: true }
    )
    assert.deepEqual(outcome, {
      status: "failed",
      reason: "The factory stopped before CI finished on its commits.",
    })
  })

  it("fails the pull request on its own trouble and lets the run go on", () => {
    const stop = new AbortController()
    const outcome = addressFailed(
      factory,
      new Error("Tests failed: 3 of 120"),
      stop,
      running(),
      { labelRemoved: false }
    )
    assert.deepEqual(outcome, {
      status: "failed",
      reason:
        "The factory hit an unexpected error. Its log on the factory host has the details.",
    })
    assert.equal(stop.signal.aborted, false)
  })
})
