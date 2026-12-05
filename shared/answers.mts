// What each agent answers the host, as structured output (see
// `run-with-extraction.mts`), and what the host makes of it.

import * as sandcastle from "@ai-hero/sandcastle"
import { z } from "zod"
import type { CheckResult } from "./checks.mts"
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
  /** What a person should look at. */
  notes: z.array(z.string()),
})

export type ReviewReport = z.infer<typeof reviewReport>

/** The reviewer's report: each acceptance criterion, its fixes, its notes. */
export const REVIEW_REPORT = sandcastle.Output.object({
  tag: "review",
  schema: reviewReport,
})

export const REVIEW_PROMPT = `Answer the host with your report as JSON in a <review> tag, and nothing else. Then the host asks you for the pull request.

- \`criteria\`: every acceptance criterion of the issue, as the issue words it, with its \`status\`: "met", "not-verifiable" (it needs Docker, a browser, a model or a service the project doesn't start for the sandbox) or "missing". For a met criterion, \`test\` names the test that proves it.
- \`changes\`: what you changed on the branch, and why, one line each.
- \`notes\`: anything a person should look at, one line each.

<review>{"criteria": [{"criterion": "An order stores its total", "status": "met", "test": "test_an_order_stores_its_total"}, {"criterion": "Checked by hand in the running app", "status": "not-verifiable"}], "changes": ["Renamed data to invoice in the route, per the glossary."], "notes": []}</review>`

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

const FOOTER =
  "---\n\nBuilt by [factory](https://github.com/Tirso0882/factory). It merges nothing: review it as you would any pull request."

const CLOSING_KEYWORDS = "Closes|Fixes|Resolves"

/** A line that closes issue `issue`, as GitHub reads one. */
const closingLine = (issue: number) =>
  new RegExp(`^\\s*(?:${CLOSING_KEYWORDS}) #${issue}\\b`, "i")

const PERSON_HEADING = "## For a person to look at"
const FINDINGS_INTRO =
  "The branch weakens these checks, and the fix attempts left them:"

/**
 * `body` with one "For a person to look at" section, just before its line
 * closing `issue`: the writer's own notes from any such sections it has, then
 * `findings`, the weakened checks the fix attempts left, which replace any
 * the host listed before. The host lists the findings itself, so no agent
 * can leave them out.
 */
const withPersonSection = (
  body: string,
  issue: number,
  findings: readonly Finding[]
) => {
  const closing = closingLine(issue)
  const notes: string[] = []
  const rest: string[] = []
  // Where we are: outside the section, in the writer's notes, or in the
  // host's findings, which run to the section's end.
  let at: "outside" | "notes" | "findings" = "outside"
  let found = false
  for (const line of body.split("\n")) {
    if (/^#{2,3}\s+For a person to look at\s*$/i.test(line)) {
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

/** The line a pull request past `limits.largeDiffLines` opens with. */
const largeDiffNote = (size: DiffSize) =>
  `> [!NOTE]\n> This pull request is large: ${diffSizeText(size)}. It may be worth splitting.`

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * Whether a "Not verified" item names `check`: by its whole command, not
 * `pnpm test` for `npm test` or `pnpm test:e2e` for `pnpm test`, or by its
 * name as "the name check" or "`name` check". A bare name such as "test" is
 * too common a word to count.
 */
const namesCheck = (item: string, { name, command }: Check) => {
  const cmd = escapeRegExp(command)
  const n = escapeRegExp(name)
  return new RegExp(
    `(?<![\\w:./-])${cmd}(?![\\w:-])|\\bthe \`?${n}\`? checks?\\b|\`${n}\` checks?\\b`,
    "i"
  ).test(item)
}

const NOT_VERIFIED_HEADING =
  /^(?:#{2,3}\s+Not verified:?|\*\*Not verified:?\*\*:?)\s*$/i

/** An item of a Markdown list: bulleted or numbered. */
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d+[.)])\s/

/**
 * `body` without the "Not verified" items that name a check in `passed`: the
 * host ran it on the branch as it ships, so an agent's word that it failed
 * doesn't stand. A section left with nothing in it goes too.
 */
const withoutPassedChecks = (
  body: string,
  issue: number,
  passed: readonly Check[]
) => {
  if (passed.length === 0) return body
  const closing = closingLine(issue)
  const out: string[] = []
  // The section's lines, held until we know whether anything is left.
  let section: string[] | undefined
  let dropping = false
  const flushSection = () => {
    if (section?.slice(1).some((line) => line.trim() !== "")) {
      out.push(...section)
    }
    section = undefined
  }
  for (const line of body.split("\n")) {
    if (NOT_VERIFIED_HEADING.test(line)) {
      flushSection()
      section = [line]
      continue
    }
    if (section && (/^#{1,6}\s|^---\s*$/.test(line) || closing.test(line))) {
      flushSection()
    }
    if (!section) {
      out.push(line)
      continue
    }
    if (LIST_ITEM.test(line)) {
      dropping = passed.some((check) => namesCheck(line, check))
    } else if (line.trim() === "") {
      dropping = false
    }
    // An item's indented lines go with it.
    if (!dropping) section.push(line)
  }
  flushSection()
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

/**
 * The pull request the host opens for issue `issue`: the reviewer's title on
 * one line, and its body with the weakened checks that survived (`findings`),
 * a closing line for the issue and the factory's footer. A `largeDiff` opens
 * the body. "Not verified" leaves out the `checks` that passed in `results`,
 * the host's run of them. A title that isn't a conventional commit is the
 * host's to warn of: release tooling may read it.
 */
export const finishPullRequest = (
  issue: number,
  draft: PullRequestDraft,
  {
    findings = [],
    largeDiff,
    checks = [],
    results = [],
  }: {
    findings?: readonly Finding[]
    largeDiff?: DiffSize | undefined
    checks?: readonly Check[]
    results?: readonly CheckResult[]
  } = {}
) => {
  const title = draft.title.trim().split("\n")[0] ?? ""
  const passed = checks.filter(({ name }) =>
    results.some((result) => result.name === name && result.exitCode === 0)
  )
  let body = withoutPassedChecks(draft.body.trim(), issue, passed)
  if (largeDiff) body = `${largeDiffNote(largeDiff)}\n\n${body}`
  if (!new RegExp(`\\b(?:${CLOSING_KEYWORDS}) #${issue}\\b`, "i").test(body)) {
    body += `\n\nCloses #${issue}`
  }
  return {
    title,
    body: `${withPersonSection(body, issue, findings)}\n\n${FOOTER}`,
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
