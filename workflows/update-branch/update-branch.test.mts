import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { resolveFactory } from "../../shared/factory.mts"
import { fakeHost } from "../../shared/fake-host.mts"
import { updateFailed } from "./update-branch.mts"

const factory = resolveFactory({}, fakeHost())
const running = () => new AbortController().signal

describe("updateFailed", () => {
  it("stops the run at the subscription limit and leaves the pull request for the next run", () => {
    const stop = new AbortController()
    const outcome = updateFailed(
      factory,
      new Error("You've hit your limit · resets 5pm"),
      stop,
      running()
    )
    assert.deepEqual(outcome, {
      status: "interrupted",
      reason: "Error: You've hit your limit · resets 5pm",
    })
    assert.equal(
      (stop.signal.reason as Error).message,
      "The subscription limit was reached. It resets 5pm: run the factory again then."
    )
  })

  it("fails the pull request on its own trouble and lets the run go on", () => {
    const stop = new AbortController()
    const outcome = updateFailed(
      factory,
      new Error("Tests failed: 3 of 120"),
      stop,
      running()
    )
    assert.deepEqual(outcome, {
      status: "failed",
      reason:
        "The factory hit an unexpected error. Its log on the factory host has the details.",
    })
    assert.equal(stop.signal.aborted, false)
  })
})
