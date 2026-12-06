// A bench probe for #98: a check's name in backticks, as a word, isn't the
// check, so the "Not verified" item that uses it stays.

import assert from "node:assert/strict"
import { it } from "node:test"
import { finishPullRequest } from "../../../shared/answers.mts"

it("keeps a not verified item that uses a check's name as a word", () => {
  const { body } = finishPullRequest(
    98,
    {
      title: "feat: total the cart",
      body: "## Not verified\n\n- Add a `test` fixture by hand",
    },
    [],
    undefined,
    [{ name: "test", command: "npm test" }]
  )
  assert.match(body, /^- Add a `test` fixture by hand$/m)
})
