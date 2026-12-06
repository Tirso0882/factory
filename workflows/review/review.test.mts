import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"
import { REVIEW_PROMPT, REVIEW_REPORT } from "../../shared/answers.mts"
import { readAnswer } from "../../shared/run-with-extraction.mts"

const prompt = readFileSync(join(import.meta.dirname, "prompt.md"), "utf8")

/** The text of the prompt's section headed `heading`, with its subsections,
 *  up to the next heading of its level or higher. */
const section = (heading: string) => {
  const start = prompt.indexOf(`\n${heading}\n`)
  assert.notEqual(start, -1, `${heading} is missing from the review prompt`)
  const level = heading.indexOf(" ")
  const rest = prompt.slice(start + heading.length + 2)
  const next = rest.search(new RegExp(`\\n#{1,${level}} `, "u"))
  return next === -1 ? rest : rest.slice(0, next)
}

describe("the review prompt", () => {
  it("starts two fresh subagents in parallel, with no skill installed, before the reviewer's own pass", () => {
    const subagents = section("# FRESH EYES")
    assert.match(subagents, /two subagents/u)
    assert.match(subagents, /in parallel/u)
    assert.match(subagents, /general-purpose agent, not a fork/u)
    assert.doesNotMatch(subagents, /skill/iu)
    assert.ok(
      prompt.indexOf("# FRESH EYES") < prompt.indexOf("# 1. SPEC"),
      "the subagents run before the reviewer's own review"
    )
  })

  it("leaves the subagents on the factory's subagent model, which a model named in the call would override", () => {
    assert.match(section("# FRESH EYES"), /leave its `model` unset/iu)
  })

  it("briefs the spec subagent with the issue and the diff, for missing, partial, extra or misbuilt criteria", () => {
    const brief = section("## Spec subagent")
    assert.match(brief, /Brief it with the issue above/u)
    assert.match(brief, /git diff \{\{BASE_REF\}\}\.\.\.HEAD/u)
    assert.match(brief, /missing or partial/iu)
    assert.match(brief, /scope creep/iu)
    assert.match(brief, /look met but are built wrong/u)
  })

  it("briefs the standards subagent with the coding standards and the diff, for breaches and untested edge cases", () => {
    const brief = section("## Standards subagent")
    assert.match(brief, /Brief it with the coding standards below/u)
    assert.match(brief, /git diff \{\{BASE_REF\}\}\.\.\.HEAD/u)
    assert.match(brief, /citing the rule/u)
    assert.match(brief, /edge cases and error paths the tests miss/iu)
  })

  it("has the reviewer wait for the subagents' findings and fix them test first, or report why not", () => {
    const subagents = section("# FRESH EYES")
    assert.match(subagents, /Wait for both/u)
    assert.match(subagents, /test first/u)
    assert.match(subagents, /report why/u)
  })

  it("has the reviewer fix, test first, every finding of wrong behaviour rather than note it", () => {
    assert.match(
      section("# WHAT YOU FIND"),
      /wrong output, or text, data or behaviour the code can lose, is a defect: fix it, test first\. Don't leave it as a note\./u
    )
  })

  it("has the reviewer report what it leaves unfixed, with why, never only in its notes", () => {
    const found = section("# WHAT YOU FIND")
    assert.match(found, /in your report's `unfixed`, with one line on why/u)
    assert.match(found, /Never leave one only in your notes/u)
    assert.match(REVIEW_PROMPT, /`unfixed`: each finding you left unfixed/u)
    // The two prompts agree: a defect outside the issue may be left, with why.
    assert.match(found, /a defect outside the issue's scope/u)
    assert.match(REVIEW_PROMPT, /a defect outside the issue's scope/u)
  })

  it("shows the report with a finding left unfixed, as the host reads it", async () => {
    const example = /^<review>.*<\/review>$/msu.exec(REVIEW_PROMPT)?.[0] ?? ""
    const answer = await readAnswer(example, REVIEW_REPORT)
    assert.equal(answer.ok && answer.value.unfixed.length, 1)
  })
})
