// What each agent answers the host, as structured output (see
// `run-with-extraction.mts`), and what the host makes of it.

import * as sandcastle from "@ai-hero/sandcastle"
import { z } from "zod"
import type { PassedCheck } from "./ci.mts"
import { type DiffSize, diffSizeText } from "./diff-size.mts"
import type { Check } from "./factory.mts"
import { type Finding, findingList } from "./weakened-checks.mts"

const MAX_REASON_CHARS = 1500

/**
 * Whether the implementer or the branch updater finished, or stopped. The
 * reason is posted publicly, so it's cut to a comment's length.
 */
export const DONE_OR_BLOCKED = sandcastle.Output.object({
  tag: "answer",
  schema: z.discriminatedUnion("status", [
    z.object({ status: z.literal("done") }),
    z.object({
      status: z.literal("blocked"),
      reason: z
        .string()
        .trim()
        .min(1)
        .transform((reason) => reason.slice(0, MAX_REASON_CHARS)),
    }),
  ]),
})

export const DONE_OR_BLOCKED_PROMPT = `Answer the host with JSON in an <answer> tag, and nothing else.

If you built everything the task asks and committed it:

<answer>{"status": "done"}</answer>

If you stopped as BLOCKED says, with your one-paragraph explanation for the maintainer:

<answer>{"status": "blocked", "reason": "The issue asks for X, but ADR 0010 says Y."}</answer>`

/** A string on one line, as the host prints it: a line break in a model's
 *  text could start a section of its own in a pull request's body. */
const oneLine = z
  .string()
  .transform((text) => text.replace(/\s+/g, " ").trim())
  .pipe(z.string().min(1))

const reviewReport = z.object({
  criteria: z.array(
    z.object({
      criterion: z.string().min(1),
      status: z.enum(["met", "not-verifiable", "missing"]),
      /** The test that proves a met criterion. */
      // Models often send null for "no test".
      test: z.string().min(1).nullish(),
    })
  ),
  /** What the reviewer changed, and why. */
  changes: z.array(z.string()),
  /** The findings the reviewer left unfixed on purpose, each with why: the
   *  pull request lists them for a person. */
  unfixed: z
    .array(
      z.object({
        finding: oneLine,
        reason: oneLine,
      })
    )
    .default([]),
  /** What else a person should look at. */
  notes: z.array(z.string()),
})

export type ReviewReport = z.infer<typeof reviewReport>

/** A finding the reviewer left unfixed on purpose, and why. */
export type UnfixedFinding = ReviewReport["unfixed"][number]

/** The reviewer's report: each acceptance criterion, its fixes, the findings
 *  it left unfixed, its notes. */
export const REVIEW_REPORT = sandcastle.Output.object({
  tag: "review",
  schema: reviewReport,
})

export const REVIEW_PROMPT = `Answer the host with your report as JSON in a <review> tag, and nothing else. Then the host asks you for the pull request.

- \`criteria\`: every acceptance criterion of the issue, as the issue words it, with its \`status\`: "met", "not-verifiable" (it needs Docker, a browser, a model or a service the project doesn't start for the sandbox) or "missing". For a met criterion, \`test\` names the test that proves it.
- \`changes\`: what you changed on the branch, and why, one line each.
- \`unfixed\`: each finding you left unfixed on purpose, a judgement call or out of the issue's scope, with its \`reason\` in one line. The host lists them in the pull request for a person. Never a defect in what the issue asks for: fix that instead.
- \`notes\`: anything else a person should look at, one line each. Never a finding: that's fixed, or in \`unfixed\`.

<review>{"criteria": [{"criterion": "An order stores its total", "status": "met", "test": "test_an_order_stores_its_total"}, {"criterion": "Checked by hand in the running app", "status": "not-verifiable"}], "changes": ["Renamed data to invoice in the route, per the glossary."], "unfixed": [{"finding": "The invoice route has no rate limit.", "reason": "Out of the issue's scope."}], "notes": []}</review>`

const pullRequestDraft = z.object({
  title: z.string().trim().min(1),
  body: z.string().trim().min(1),
})

export type PullRequestDraft = z.infer<typeof pullRequestDraft>

/** The reviewer's pull request. The host fixes it up before opening it. */
export const PULL_REQUEST_DRAFT = sandcastle.Output.object({
  tag: "pull-request",
  schema: pullRequestDraft,
})

export const PULL_REQUEST_PROMPT = `Answer the host with the pull request as JSON in a <pull-request> tag, and nothing else: its \`title\` and its Markdown \`body\`, as THE TITLE and THE BODY say.

<pull-request>{"title": "feat(agent): hand a support case to the operator", "body": "## Summary\\n\\n..."}</pull-request>`

const CONVENTIONAL_TITLE =
  /^(feat|fix|docs|test|refactor|perf|build|ci|chore|style)(\([\w./-]+\))?!?: \S/

const BUILT_BY =
  "---\n\nBuilt by [factory](https://github.com/Tirso0882/factory)."
const FOOTER = `${BUILT_BY} It merges nothing: review it as you would any pull request.`

/** `body` ending with `line`, once the factory turned on auto-merge for it:
 *  its footer no longer says the factory merges nothing. */
export const autoMergedBody = (body: string, line: string) => {
  // GitHub keeps a body edited on its site with Windows line endings.
  const trimmed = body.replace(/\r\n/g, "\n").trim()
  const text = trimmed.endsWith(FOOTER)
    ? `${trimmed.slice(0, -FOOTER.length)}${BUILT_BY}`
    : trimmed
  return `${text}\n\n${line}`
}

const PERSON_HEADING = "## For a person to look at"
const PERSON_HEADING_LINE = /^#{2,3}\s+For a person to look at\s*$/i
const FINDINGS_INTRO =
  "The branch weakens these checks, and the fix attempts left them:"
const UNFIXED_INTRO = "The reviewer left these findings unfixed:"

/** Each finding left unfixed as a list item, on one line: a line break in a
 *  model's text could start a section of its own. A finding ends as a
 *  sentence before its reason, keeping a question mark or ellipsis it has. */
const unfixedList = (unfixed: readonly UnfixedFinding[]) =>
  unfixed
    .map(({ finding, reason }) => {
      const line = (text: string) => text.replace(/\s+/g, " ").trim()
      const said = line(finding).replace(/[;:,]+$/, "")
      const sentence = /[.?!…]$/.test(said) ? said : `${said}.`
      return `- ${sentence} Why: ${line(reason)}`
    })
    .join("\n")

/** The line of a body that closes `issue`. */
const closingLine = (issue: number) =>
  new RegExp(`^\\s*(?:Closes|Fixes|Resolves) #${issue}\\b`, "i")

/**
 * `body` with one "For a person to look at" section, just before its line
 * closing `issue`: the writer's own notes from any such sections it has, then
 * `unfixed`, the findings the reviewer left unfixed, then `findings`, the
 * weakened checks the fix attempts left, which replace any the host listed
 * before. The host lists both itself, so no agent can leave them out. The
 * unfixed findings come before the weakened checks so that a later pass,
 * which has no report, reads them back as notes and keeps them.
 */
const withPersonSection = (
  body: string,
  issue: number,
  findings: readonly Finding[],
  unfixed: readonly UnfixedFinding[] = []
) => {
  const closing = closingLine(issue)
  const notes: string[] = []
  const rest: string[] = []
  // Where we are: outside the section, in the writer's notes, or in the
  // host's findings, which run to the section's end.
  let at: "outside" | "notes" | "findings" = "outside"
  let found = false
  for (const line of body.split("\n")) {
    if (PERSON_HEADING_LINE.test(line)) {
      at = "notes"
      found = true
      continue
    }
    // The next section, a rule (the footer's) or the closing line ends it.
    if (/^#{1,2}\s|^---\s*$/.test(line) || closing.test(line)) at = "outside"
    if (at === "outside") {
      rest.push(line)
      continue
    }
    if (line.trim() === FINDINGS_INTRO) at = "findings"
    if (at === "notes") notes.push(line)
  }
  const parts = [
    notes.join("\n").trim(),
    ...(unfixed.length === 0 ? [] : [UNFIXED_INTRO, unfixedList(unfixed)]),
    ...(findings.length === 0 ? [] : [FINDINGS_INTRO, findingList(findings)]),
  ].filter((part) => part !== "")
  if (!found && parts.length === 0) return body
  const others = rest
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  if (parts.length === 0) return others
  const section = [PERSON_HEADING, ...parts].join("\n\n")
  const lines = others.split("\n")
  const closingAt = lines.findLastIndex((line) => closing.test(line))
  if (closingAt === -1) return `${others}\n\n${section}`
  const before = lines.slice(0, closingAt).join("\n").trim()
  const after = lines.slice(closingAt).join("\n")
  return [before, section, after].filter((part) => part !== "").join("\n\n")
}

/**
 * An open pull request's `body` with `findings`, the weakened checks the
 * branch has now, in its "For a person to look at" section, in place of the
 * ones it listed.
 */
export const listFindings = (
  body: string,
  issue: number,
  findings: readonly Finding[]
) => {
  // GitHub keeps a body edited on its site with Windows line endings.
  const trimmed = body.replace(/\r\n/g, "\n").trim()
  const footed = trimmed.endsWith(FOOTER)
  const text = footed ? trimmed.slice(0, -FOOTER.length).trimEnd() : trimmed
  const listed = withPersonSection(text, issue, findings)
  return footed ? `${listed}\n\n${FOOTER}` : listed
}

const NOT_VERIFIED_HEADING = /^#{2,3}\s+Not verified\s*$/i
const CI_PASSED = "CI passed on `"
const UNTICKED = /^(\s*[-*+]\s+)\[ \](\s.*)$/
/** Words of an item only a person can check: CI passing doesn't cover it. */
const NEEDS_PERSON =
  /\b(by hand|manual(ly)?|browser|person|people|human|looks?|looking|visual(ly)?|screenshots?|eyeball|click|decid(e|es|ing)|decision|judge?ment)\b/i

/** Whether a Not verified item names a check CI ran, and needs no person.
 *  It names one in code, followed by "check", "job" or "suite", as "the
 *  `e2e` job": a check called "test" or "build" is also a plain word, and
 *  "Test the migration" or "Add a `test` fixture" isn't what CI ran. A
 *  matrix job's name counts without its parameters: "`test`" for
 *  "test (20)". */
const coveredByCi = (item: string, checks: readonly PassedCheck[]) =>
  !NEEDS_PERSON.test(item) &&
  checks.some(({ name }) =>
    [name, name.replace(/\s*\(.*\)\s*$/, "")].some(
      (candidate) =>
        candidate.trim() !== "" &&
        new RegExp(
          `\`${escaped(candidate.trim())}\`\\s+(?:check|job|suite)s?\\b`,
          "i"
        ).test(item)
    )
  )

/** Ticks the items under the Not verified `heading` that `checks` cover, and
 *  adds `note` at the section's end, in `lines`. */
const noteUnder = (
  lines: string[],
  heading: number,
  closing: RegExp,
  note: string,
  checks: readonly PassedCheck[]
) => {
  // The next section, a rule or the closing line ends it.
  let end = lines.findIndex(
    (line, i) =>
      i > heading && (/^#{1,2}\s|^---\s*$/.test(line) || closing.test(line))
  )
  if (end === -1) end = lines.length
  for (let i = heading + 1; i < end; i++) {
    const item = UNTICKED.exec(lines[i]!)
    if (item && coveredByCi(item[2]!, checks)) {
      lines[i] = `${item[1]}[x]${item[2]}`
    }
  }
  let last = end - 1
  while (last > heading && lines[last]!.trim() === "") last--
  lines.splice(last + 1, 0, "", note)
}

/**
 * An open pull request's `body`, once CI passed on `sha` with `checks`: a line
 * under its "Not verified" section saying so, linking each check's run, in
 * place of any such line for an earlier commit, and the items a check CI ran
 * clearly covers ticked. Everything else stays as it is, a person's edits too.
 * With no section, the line goes where it would be: before the section for a
 * person, the line closing `issue` or the footer, whichever comes first.
 */
export const noteCiPassed = (
  body: string,
  issue: number,
  sha: string,
  checks: readonly PassedCheck[]
) => {
  if (checks.length === 0) return body
  const note = `${CI_PASSED}${sha.slice(0, 7)}\`: ${checks
    .map(({ name, url }) => `[${name}](${url})`)
    .join(", ")}`
  const closing = closingLine(issue)
  // GitHub keeps a body edited on its site with Windows line endings.
  const trimmed = body.replace(/\r\n/g, "\n").trim()
  const footed = trimmed.endsWith(FOOTER)
  const text = footed ? trimmed.slice(0, -FOOTER.length).trimEnd() : trimmed
  const lines: string[] = []
  for (const line of text.split("\n")) {
    if (!line.startsWith(CI_PASSED)) {
      lines.push(line)
      continue
    }
    // Drop the earlier note with the blank line that set it apart.
    if (lines.at(-1)?.trim() === "") lines.pop()
  }
  const heading = lines.findIndex((line) => NOT_VERIFIED_HEADING.test(line))
  if (heading === -1) {
    const before = lines.findIndex(
      (line) => PERSON_HEADING_LINE.test(line) || closing.test(line)
    )
    if (before === -1) lines.push("", note)
    else lines.splice(before, 0, note, "")
  } else {
    noteUnder(lines, heading, closing, note, checks)
  }
  const noted = lines.join("\n")
  return footed ? `${noted}\n\n${FOOTER}` : noted
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * Whether `item` names `check`: its command anywhere, or its name followed
 * by "check", in backticks or not: "the lint check", "the `lint` check". A
 * name alone isn't enough, in backticks or not: "Add a `test` fixture" and
 * "the e2e test checks" use it as a word.
 */
const namesCheck = (item: string, { name, command }: Check) =>
  new RegExp(`(?<![\\w:-])${escaped(command)}(?![\\w:-])`).test(item) ||
  new RegExp(`\\bthe\\s+\`?${escaped(name)}\`?\\s+check\\b`, "i").test(item)

/** A list item at the top of a section: a bullet or a number. */
const ITEM = /^(?:[-*+]|\d+[.)])\s/

/**
 * `body` with no "Not verified" item that names one of `passed`, the checks
 * the host ran on the branch as it ships and saw pass: the host's run beats
 * any agent's word. The section goes once only its heading is left.
 */
const withoutPassedChecks = (
  body: string,
  issue: number,
  passed: readonly Check[]
) => {
  if (passed.length === 0) return body
  const closing = closingLine(issue)
  const out: string[] = []
  // The "Not verified" section being read, its heading first.
  let section: string[] | undefined
  // Whether the item being read goes, with the lines indented under it.
  let dropping = false
  const close = () => {
    if (section?.slice(1).some((line) => line.trim() !== "")) {
      out.push(...section)
    }
    section = undefined
  }
  for (const line of body.split("\n")) {
    if (/^#{2,3}\s+Not verified\s*$/i.test(line)) {
      close()
      section = [line]
      continue
    }
    // Any heading, a rule (the footer's) or the closing line ends it.
    if (/^#{1,6}\s|^---\s*$/.test(line) || closing.test(line)) close()
    if (!section) {
      out.push(line)
      continue
    }
    if (ITEM.test(line)) {
      dropping = passed.some((check) => namesCheck(line, check))
    } else if (/^\S/.test(line)) dropping = false
    if (!dropping) section.push(line)
  }
  close()
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

/**
 * The items under `body`'s "Not verified" headings that no check of
 * `checks`, the ones CI passed, covers: each a criterion a person still has
 * to check. A box ticked by the agent that wrote the body is only its word,
 * so the host trusts only its own CI run. A fenced block's lines are text,
 * not the pull request's sections.
 */
export const unverifiedItems = (
  body: string,
  issue: number,
  checks: readonly PassedCheck[]
) => {
  const closing = closingLine(issue)
  const items: string[] = []
  let inSection = false
  let fenced = false
  // GitHub keeps a body edited on its site with Windows line endings.
  for (const line of body.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced) continue
    if (NOT_VERIFIED_HEADING.test(line)) {
      inSection = true
      continue
    }
    // Any heading, a rule (the footer's) or the closing line ends it.
    if (/^#{1,6}\s|^---\s*$/.test(line) || closing.test(line)) {
      inSection = false
    }
    if (inSection && ITEM.test(line) && !coveredByCi(line, checks)) {
      items.push(line)
    }
  }
  return items
}

/** The line a pull request past `limits.largeDiffLines` opens with. */
const largeDiffNote = (size: DiffSize) =>
  `> [!NOTE]\n> This pull request is large: ${diffSizeText(size)}. It may be worth splitting.`

/**
 * The pull request the host opens for issue `issue`: the reviewer's title on one
 * line, and its body with the weakened checks that survived, a closing line
 * for the issue and the factory's footer. A `largeDiff` opens the body. A title
 * that isn't a conventional commit is the host's to warn of: release tooling
 * may read it. `passed` are the checks the host's run on the branch passed:
 * the body's "Not verified" section lists none of them. `unfixed` are the
 * findings the reviewer left unfixed, for a person to look at.
 */
export const finishPullRequest = (
  issue: number,
  draft: PullRequestDraft,
  findings: readonly Finding[] = [],
  largeDiff?: DiffSize,
  passed: readonly Check[] = [],
  unfixed: readonly UnfixedFinding[] = []
) => {
  const title = draft.title.trim().split("\n")[0] ?? ""
  let body = withoutPassedChecks(draft.body.trim(), issue, passed)
  if (largeDiff) body = `${largeDiffNote(largeDiff)}\n\n${body}`
  if (!new RegExp(`\\b(Closes|Fixes|Resolves) #${issue}\\b`, "i").test(body)) {
    body += `\n\nCloses #${issue}`
  }
  return {
    title,
    body: `${withPersonSection(body, issue, findings, unfixed)}\n\n${FOOTER}`,
    titleIsConventional: CONVENTIONAL_TITLE.test(title),
  }
}

const commentBody = z.string().trim().min(1)

/**
 * What the review addresser posts: its replies to your thread comments, by
 * their node ids, and comments on the pull request. The host posts them.
 */
export const FEEDBACK_ANSWER = sandcastle.Output.object({
  tag: "answer",
  schema: z.object({
    threadReplies: z
      .array(z.object({ commentId: z.string().min(1), body: commentBody }))
      .default([]),
    topLevelComments: z.array(z.object({ body: commentBody })).default([]),
  }),
})

export const FEEDBACK_PROMPT = `Answer the host with JSON in an <answer> tag, and nothing else. The host posts it on the pull request, as the factory.

- \`threadReplies\`: your reply to a review comment, by the \`commentId\` it has in the feedback.
- \`topLevelComments\`: comments on the pull request itself, for feedback that isn't in a thread.

Use empty lists when you have nothing to say.

<answer>{"threadReplies": [{"commentId": "PRRC_kwDOexample", "body": "Renamed to \`invoice\` in 1a2b3c4."}], "topLevelComments": [{"body": "Kept the retry: ADR 0004 says every call to the payment service retries once."}]}</answer>`
