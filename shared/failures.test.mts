import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  errorSummary,
  isApiTrouble,
  isAuthFailure,
  isLimitReached,
  stopRunFor,
  withRetry,
} from "./failures.mts"

describe("errorSummary", () => {
  it("joins an agent's exit line with the reason on the line after it", () => {
    assert.equal(
      errorSummary(
        new Error(
          "claude-code exited with code 1:\nYou've hit your 5-hour limit · resets 9pm (Europe/Warsaw)\n    at Orchestrator.ts:245"
        )
      ),
      "Error: claude-code exited with code 1: You've hit your 5-hour limit · resets 9pm (Europe/Warsaw)"
    )
  })

  it("keeps only the first line when it doesn't end in a colon", () => {
    assert.equal(
      errorSummary(
        new Error("Tests failed: 3 of 120\n    at run (checks.mts:9)")
      ),
      "Error: Tests failed: 3 of 120"
    )
  })

  it("keeps a first line ending in a colon when nothing follows it", () => {
    assert.equal(
      errorSummary(new Error("claude-code exited with code 1:\n\n")),
      "Error: claude-code exited with code 1:"
    )
  })
})

describe("isApiTrouble", () => {
  for (const message of [
    "API Error: 529 Overloaded",
    "Error: rate limit exceeded",
    "request failed: 503 Service Unavailable",
    "read ECONNRESET",
    "getaddrinfo EAI_AGAIN api.anthropic.com",
    "socket hang up",
  ]) {
    it(`counts "${message}"`, () => {
      assert.equal(isApiTrouble(new Error(message)), true)
    })
  }

  it("doesn't count a ticket's own failure", () => {
    assert.equal(isApiTrouble(new Error("Tests failed: 3 of 120")), false)
  })

  it("doesn't count the subscription limit, which a retry can't pass", () => {
    assert.equal(
      isApiTrouble(new Error("You've hit your 5-hour limit · resets 3pm")),
      false
    )
  })

  it("reads only the start of the error, not the agent output after it", () => {
    const error = new Error(`Agent exited 1.\n${"x".repeat(600)} returns 429`)
    assert.equal(isApiTrouble(error), false)
  })
})

describe("isAuthFailure", () => {
  for (const message of [
    "Failed to authenticate. API Error: 401",
    "invalid x-api-key",
    "OAuth token has expired",
  ]) {
    it(`counts "${message}"`, () => {
      assert.equal(isAuthFailure(new Error(message)), true)
    })
  }

  it("doesn't count API trouble", () => {
    assert.equal(isAuthFailure(new Error("API Error: 529 Overloaded")), false)
  })
})

describe("isLimitReached", () => {
  for (const message of [
    "You've hit your limit · resets 5pm",
    "You've hit your 5-hour limit · resets 3pm (Europe/Madrid)",
    "You've hit your session limit · resets 11am",
    "Claude usage limit reached|1764781200",
  ]) {
    it(`counts "${message}"`, () => {
      assert.equal(isLimitReached(new Error(message)), true)
    })
  }

  for (const message of [
    "Error: rate limit exceeded",
    "You've hit your rate limit, try again in a minute",
  ]) {
    it(`doesn't count a rate limit, which passes in a minute: "${message}"`, () => {
      assert.equal(isLimitReached(new Error(message)), false)
    })
  }

  it("reads only the start of the error, not the agent output after it", () => {
    const error = new Error(
      `Agent exited 1.\n${"x".repeat(600)} You've hit your limit`
    )
    assert.equal(isLimitReached(error), false)
  })
})

describe("withRetry", () => {
  const retries = { agentAttempts: 3, delayMs: 0 }
  const failingWith = (message: string) => {
    let attempts = 0
    const run = () => {
      attempts++
      return Promise.reject(new Error(message))
    }
    return { run, attempts: () => attempts }
  }

  it("retries API trouble", async () => {
    const agent = failingWith("API Error: 529 Overloaded")
    await assert.rejects(
      withRetry("implementer", retries, AbortSignal.timeout(5000), agent.run)
    )
    assert.equal(agent.attempts(), 3)
  })

  it("doesn't retry the subscription limit, even sent as a 429", async () => {
    const agent = failingWith(
      "API Error: 429 You've hit your session limit · resets 11am"
    )
    await assert.rejects(
      withRetry("implementer", retries, AbortSignal.timeout(5000), agent.run),
      /session limit/
    )
    assert.equal(agent.attempts(), 1)
  })
})

describe("stopRunFor", () => {
  const stopReason = (message: string) => {
    const stop = new AbortController()
    stopRunFor(new Error(message), stop)
    return stop.signal.aborted ? (stop.signal.reason as Error).message : null
  }

  it("stops the run at the subscription limit, saying when it resets", () => {
    assert.equal(
      stopReason("You've hit your 5-hour limit · resets 3pm (Europe/Madrid)"),
      "The subscription limit was reached. It resets 3pm (Europe/Madrid): run the factory again then."
    )
  })

  it("reads when the limit resets from the older wording's timestamp", () => {
    assert.equal(
      stopReason("Claude usage limit reached|1764781200"),
      "The subscription limit was reached. It resets 2025-12-03 17:00 UTC: run the factory again then."
    )
  })

  it("stops the run at the limit even when the message doesn't say when it resets", () => {
    assert.equal(
      stopReason("You've hit your limit"),
      "The subscription limit was reached: run the factory again once it resets."
    )
  })

  it("stops the run when the agent can't log in", () => {
    assert.equal(
      stopReason("Failed to authenticate. API Error: 401"),
      "The agent can't log in: renew CLAUDE_CODE_OAUTH_TOKEN with `claude setup-token`."
    )
  })

  it("lets the run go on through API trouble", () => {
    assert.equal(stopReason("API Error: 529 Overloaded"), null)
  })
})
