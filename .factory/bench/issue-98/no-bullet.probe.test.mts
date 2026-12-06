// A bench probe for #98: a "Not verified" section that says what's left in
// a sentence, with no bullet, stays.

import assert from "node:assert/strict"
import { it } from "node:test"
import { finishPullRequest } from "../../../shared/answers.mts"

it("keeps a not verified section with no bullet", () => {
  const { body } = finishPullRequest(
    98,
    {
      title: "feat: total the cart",
      body: "## Not verified\n\nThe cart needs a look in Safari.",
    },
    [],
    undefined,
    [{ name: "test", command: "npm test" }]
  )
  assert.match(body, /^## Not verified\n\nThe cart needs a look in Safari\.$/m)
})
