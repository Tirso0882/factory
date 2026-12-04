// What a branch adds that weakens a check: a lint or type suppression with
// no comment saying why, a skipped or focused test, a deleted test file. The
// host scans the branch's diff with the checks, rather than taking the
// implementer's word that it weakened none.

/** One line the branch adds, or a file it deletes, that weakens a check. */
export type Finding = {
  file: string
  /** Its line in the branch's version of the file, and the line's text.
   *  A deleted file has neither. */
  line?: number
  text?: string
  /** What's wrong with it, in a few words. */
  problem: string
}

/** An added line, with the line before it in the branch's version. */
type AddedLine = { file: string; line: number; text: string; above?: string }

/** The path a "--- " or "+++ " line names, without its `prefix`, or the tab
 *  git ends it with when it has a space. */
const path = (row: string, prefix: string) => {
  const named = row.slice(4).replace(/\t$/, "")
  return named.startsWith(prefix) ? named.slice(prefix.length) : named
}

/** What `diff` adds, line by line, and the files it deletes. */
const readDiff = (diff: string) => {
  const added: AddedLine[] = []
  const deleted: string[] = []
  let from = ""
  let file = ""
  let line = 0
  let above: string | undefined
  // In a hunk, "--- " and "+++ " start a removed "-- " and an added "++ ".
  let inHunk = false
  for (const row of diff.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row)
    if (hunk) {
      line = Number(hunk[1])
      above = undefined
      inHunk = true
    } else if (row.startsWith("diff --git ")) {
      from = file = ""
      inHunk = false
    } else if (!inHunk && row.startsWith("--- ")) {
      from = path(row, "a/")
    } else if (!inHunk && row.startsWith("+++ ")) {
      file = path(row, "b/")
      if (file === "/dev/null") deleted.push(from)
    } else if (row.startsWith("+")) {
      added.push({ file, line, text: row.slice(1), above })
      above = row.slice(1)
      line++
    } else if (row.startsWith(" ")) {
      above = row.slice(1)
      line++
    }
  }
  return { added, deleted }
}

/** A lockfile: tools write it, and its lines are data, never suppressions. */
const isLockfile = (file: string) =>
  /(?:^|\/)(?:[^/]*\.lock|[^/]*-lock\.(?:json|ya?ml)|npm-shrinkwrap\.json|go\.sum)$/.test(
    file
  )

/** A test file, by the names test runners look for. */
const isTestFile = (file: string) =>
  /(?:^|\/)(?:tests?|__tests__|spec)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]*\.py$|_test\.py$/.test(
    file
  )

/** Documentation: no check runs it, so a directive in it is only prose. */
const isDocs = (file: string) => /\.(?:md|mdx|rst|txt|adoc)$/i.test(file)

/**
 * Each suppression, by the directive and the arguments it takes, as its tool
 * reads it: ESLint and TypeScript only where a comment starts with it. An
 * ESLint rule list runs to its `-- reason` or the comment's end, so it isn't
 * read as a reason.
 */
const SUPPRESSIONS = [
  {
    name: "an eslint-disable",
    directive:
      /(?:\/\/|\/\*)\s*eslint-disable(?:-next-line|-line)?.*?(?=--|\*\/|$)/,
  },
  { name: "a @ts-ignore", directive: /(?:\/\/|\/\*)\s*@ts-ignore\b/ },
  {
    name: "a @ts-expect-error",
    directive: /(?:\/\/|\/\*)\s*@ts-expect-error\b/,
  },
  {
    name: "a # type: ignore",
    directive: /#\s*type:\s*ignore(?:\[[^\]]*\])?/,
  },
  {
    name: "a # noqa",
    directive: /#\s*noqa(?::\s*[A-Z]+\d+(?:\s*,\s*[A-Z]+\d+)*)?/,
  },
]

const ANY_DIRECTIVE = SUPPRESSIONS.map(
  ({ directive }) => directive.source
).join("|")
const DIRECTIVES = new RegExp(ANY_DIRECTIVE, "gi")

/** What a test runner's `.skip(` and `.only(` hang off. */
const RUNNER = String.raw`\b(?:describe|context|suite|it|test|specify)`

/**
 * Tests a run leaves out. No reason excuses them: a skipped test checks
 * nothing, and a focused one stops the rest from running.
 */
const SKIPPED_TESTS = [
  {
    problem: "a skipped test",
    pattern: new RegExp(String.raw`${RUNNER}\.skip\(|\bx(?:it|describe)\(`),
  },
  {
    problem: "a focused test",
    pattern: new RegExp(String.raw`${RUNNER}\.only\(`),
  },
  { problem: "a skipped test", pattern: /@pytest\.mark\.skip\b/ },
]

/**
 * node:test's own ways to leave a test out: the test context's `t.skip()`,
 * and the `skip` and `only` options. Only in a test file, where an object's
 * `skip: true` is a test's option rather than some other setting.
 */
const SKIPPED_NODE_TESTS = [
  { problem: "a skipped test", pattern: /\b(?:t|ctx)\.skip\(/ },
  { problem: "a skipped test", pattern: /\bskip\s*:\s*(?:true\b|["'`])/ },
  { problem: "a focused test", pattern: /\bonly\s*:\s*true\b/ },
]

/** Whether `index` in a line of code falls inside a quoted string. */
const inString = (text: string, index: number) => {
  let quote: string | undefined
  for (let i = 0; i < index; i++) {
    const char = text[i]!
    if (char === "\\") i++
    else if (quote === undefined) {
      if ("\"'`".includes(char)) quote = char
    } else if (char === quote) quote = undefined
  }
  return quote !== undefined
}

/** Where `pattern` first matches `text` as code, not inside a string. A
 *  directive or a skip in a string, such as a test's fixture, does nothing. */
const matchInCode = (text: string, pattern: RegExp) =>
  [...text.matchAll(new RegExp(pattern, "gi"))].find(
    ({ index }) => !inString(text, index)
  )

/** Words: what a reason has and comment markers and rule codes don't. */
const hasWords = (text: string) => /\p{L}{2,}/u.test(text)

/** A comment line, not code, a shebang or a Rust attribute. */
const isComment = (text: string) => /^(?:\/\/|\/\*|\*|#(?![![]))/.test(text)

/**
 * Whether a suppression says why: after the directives on its own line, or
 * in a comment of its own on the line above.
 */
const explained = (text: string, start: number, above: string | undefined) => {
  // A block comment's reason ends with it: code after it is no reason.
  const own = text.slice(start)
  const reason = own.startsWith("/*") ? own.split("*/")[0]! : own
  if (hasWords(reason.replace(DIRECTIVES, ""))) return true
  const comment = above?.trim() ?? ""
  return (
    isComment(comment) &&
    !new RegExp(ANY_DIRECTIVE, "i").test(comment) &&
    hasWords(comment)
  )
}

/** What an added line weakens, in a few words each. */
const problems = ({ file, text, above }: AddedLine) => [
  ...SUPPRESSIONS.flatMap(({ name, directive }) => {
    const match = matchInCode(text, directive)
    return match && !explained(text, match.index, above)
      ? [`${name} with no comment saying why`]
      : []
  }),
  ...[...SKIPPED_TESTS, ...(isTestFile(file) ? SKIPPED_NODE_TESTS : [])]
    .filter(({ pattern }) => matchInCode(text, pattern))
    .map(({ problem }) => problem),
]

/** What `diff`, a branch's `git diff`, adds that weakens a check. */
export const weakenedChecks = (diff: string): Finding[] => {
  const { added, deleted } = readDiff(diff)
  return [
    ...added
      .filter(({ file }) => !isLockfile(file) && !isDocs(file))
      .flatMap((added) =>
        problems(added).map((problem) => ({
          file: added.file,
          line: added.line,
          text: added.text.trim(),
          problem,
        }))
      ),
    ...deleted
      .filter(isTestFile)
      .map((file) => ({ file, problem: "a deleted test file" })),
  ]
}

/** A finding by what it is, not where: a line moves when lines above it do. */
const findingKey = ({ file, text, problem }: Finding) =>
  JSON.stringify([file, text, problem])

/** The `findings` that aren't among the `known` ones. */
export const newFindings = (
  findings: readonly Finding[],
  known: readonly Finding[]
) => {
  const knownKeys = new Set(known.map(findingKey))
  return findings.filter((finding) => !knownKeys.has(findingKey(finding)))
}

/** A finding on one line: where it is, what's wrong, and the line. */
export const findingText = ({ file, line, text, problem }: Finding) =>
  line === undefined
    ? `${file}: ${problem}`
    : `${file}:${line}: ${problem}: \`${text}\``

/** The findings as a Markdown list, one a line. */
export const findingList = (findings: readonly Finding[]) =>
  findings.map((finding) => `- ${findingText(finding)}`).join("\n")
