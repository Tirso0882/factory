import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { resolveFactory } from "./shared/factory.mts"
import { fakeHost } from "./shared/fake-host.mts"
import { runSetupSteps } from "./shared/setup.mts"
import { ticketFailed } from "./ticket.mts"

const factory = resolveFactory({}, fakeHost())
const running = () => new AbortController().signal

/** What a setup step that never returns rejects with once `signal` aborts. */
const stoppedDuringSetup = (signal: AbortSignal) =>
  runSetupSteps(
    { exec: () => new Promise<never>(() => {}) },
    [{ command: "npm ci" }],
    signal
  ).then(
    () => assert.fail("The setup finished."),
    (error: unknown) => error
  )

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

  it("names the reason an agent exited with, in the summary, when it hit the subscription limit", () => {
    const stop = new AbortController()
    const outcome = ticketFailed(
      factory,
      new Error(
        "claude-code exited with code 1:\nYou've hit your 5-hour limit · resets 9pm (Europe/Warsaw)"
      ),
      stop,
      running()
    )
    assert.deepEqual(outcome, {
      status: "interrupted",
      reason:
        "Error: claude-code exited with code 1: You've hit your 5-hour limit · resets 9pm (Europe/Warsaw)",
    })
    assert.equal(
      (stop.signal.reason as Error).message,
      "The subscription limit was reached. It resets 9pm (Europe/Warsaw): run the factory again then."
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

  it("treats a setup stopped by Ctrl-C as interrupted, which leaves the issue uncommented", async () => {
    const stop = new AbortController()
    const deadline = new AbortController().signal
    const setup = stoppedDuringSetup(AbortSignal.any([stop.signal, deadline]))
    stop.abort(new Error("Stopped by Ctrl-C."))
    const outcome = ticketFailed(factory, await setup, stop, deadline)
    assert.deepEqual(outcome, {
      status: "interrupted",
      reason: "Error: Stopped by Ctrl-C.",
    })
  })

  it("hands a ticket to a person when its deadline stops its setup", async () => {
    const stop = new AbortController()
    const deadline = AbortSignal.timeout(1)
    const error = await stoppedDuringSetup(
      AbortSignal.any([stop.signal, deadline])
    )
    const outcome = ticketFailed(factory, error, stop, deadline)
    assert.deepEqual(outcome, {
      status: "handed-off",
      reason: "It ran past its 3-hour limit.",
    })
    assert.equal(stop.signal.aborted, false)
  })
})
