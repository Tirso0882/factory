import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"
import { REVIEW_PROMPT } from "../../shared/answers.mts"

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

  it("has the reviewer fix every finding of wrong behaviour test first, not leave it as a note", () => {
    const fix = section("# FIX AND CHECK")
    assert.match(fix, /wrong output/u)
    assert.match(fix, /can lose/u)
    assert.match(fix, /is a defect: fix it, test first/u)
    assert.match(fix, /never leave it as a note/iu)
  })

  it("has the reviewer report what it leaves unfixed on purpose, each with why, for the pull request", () => {
    const fix = section("# FIX AND CHECK")
    assert.match(fix, /judgement call/u)
    assert.match(fix, /out of the issue's scope/u)
    assert.match(fix, /`unfixed`/u)
    assert.match(fix, /For a person to look at/u)
    assert.match(section("# REPORT"), /what you left unfixed, and why/u)
  })

  it("lets the report leave a defect outside the issue unfixed, as the review prompt does", () => {
    assert.match(REVIEW_PROMPT, /Never a defect in what the issue asks for/u)
    assert.doesNotMatch(REVIEW_PROMPT, /isn't one: you fix it/u)
  })
})
