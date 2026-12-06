import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  DONE_OR_BLOCKED,
  FEEDBACK_ANSWER,
  PULL_REQUEST_DRAFT,
  REVIEW_REPORT,
  type ReviewReport,
  finishPullRequest,
  listFindings,
  noteCiPassed,
} from "./answers.mts"
import { passedChecks } from "./checks.mts"
import { readAnswer } from "./run-with-extraction.mts"

const tagged = (tag: string, value: unknown) =>
  `<${tag}>${JSON.stringify(value)}</${tag}>`

describe("an agent's done or blocked answer", () => {
  const read = (value: unknown) =>
    readAnswer(tagged(DONE_OR_BLOCKED.tag, value), DONE_OR_BLOCKED)

  it("reads done", async () => {
    const answer = await read({ status: "done" })

    assert.deepEqual(answer, { ok: true, value: { status: "done" } })
  })

  it("reads blocked with its reason trimmed", async () => {
    const answer = await read({
      status: "blocked",
      reason: "  ADR 0010 forbids it.\n",
    })

    assert.deepEqual(answer, {
      ok: true,
      value: { status: "blocked", reason: "ADR 0010 forbids it." },
    })
  })

  it("doesn't take blocked without a reason", async () => {
    const missing = await read({ status: "blocked" })
    const blank = await read({ status: "blocked", reason: " " })

    assert.equal(missing.ok, false)
    assert.equal(blank.ok, false)
  })

  it("cuts a long reason, since it's posted on the issue", async () => {
    const answer = await read({ status: "blocked", reason: "x".repeat(5000) })

    assert.equal(
      answer.ok && answer.value.status === "blocked" && answer.value.reason,
      "x".repeat(1500)
    )
  })
})

describe("the reviewer's report", () => {
  const report: ReviewReport = {
    criteria: [
      {
        criterion: "A turn stores both messages",
        status: "met",
        test: "test_a_turn_stores_both_messages",
      },
      {
        criterion: "Checked by hand in the Compose stack",
        status: "not-verifiable",
        test: null,
      },
      { criterion: "The operator sees the case", status: "missing" },
    ],
    changes: ["Renamed `user` to `shopper` in the route, per the glossary."],
    unfixed: [],
    notes: [],
  }
  const read = (value: unknown) =>
    readAnswer(tagged(REVIEW_REPORT.tag, value), REVIEW_REPORT)

  it("reads an unfixed finding written over several lines as one line", async () => {
    const answer = await read({
      ...report,
      unfixed: [
        {
          finding: "A total is dropped\n## when it's negative",
          reason: "Out of scope.\n\nCloses #42",
        },
      ],
    })

    assert.deepEqual(answer.ok && answer.value.unfixed, [
      {
        finding: "A total is dropped ## when it's negative",
        reason: "Out of scope. Closes #42",
      },
    ])
  })

  it("reads each criterion's status, with or without its test", async () => {
    const answer = await read(report)

    assert.deepEqual(answer, { ok: true, value: report })
  })

  it("reads each finding left unfixed, with its reason", async () => {
    const answer = await read({
      ...report,
      unfixed: [
        {
          finding: "The cart rounds each line, not the total.",
          reason: "The issue doesn't say which one the shop wants.",
        },
      ],
    })

    assert.deepEqual(answer, {
      ok: true,
      value: {
        ...report,
        unfixed: [
          {
            finding: "The cart rounds each line, not the total.",
            reason: "The issue doesn't say which one the shop wants.",
          },
        ],
      },
    })
  })

  it("reads a report with no findings left unfixed as none", async () => {
    const answer = await read({
      criteria: report.criteria,
      changes: report.changes,
      notes: report.notes,
    })

    assert.deepEqual(answer, { ok: true, value: report })
  })

  it("doesn't take a finding left unfixed without a reason", async () => {
    const answer = await read({
      ...report,
      unfixed: [{ finding: "The cart rounds each line.", reason: " " }],
    })

    assert.equal(answer.ok, false)
  })

  it("takes only the three statuses it knows", async () => {
    const answer = await read({
      ...report,
      criteria: [{ criterion: "X", status: "partly" }],
    })

    assert.equal(answer.ok, false)
  })
})

const FOOTER =
  "---\n\nBuilt by [factory](https://github.com/Tirso0882/factory). It merges nothing: review it as you would any pull request."

describe("the reviewer's pull request", () => {
  const read = (value: unknown) =>
    readAnswer(tagged(PULL_REQUEST_DRAFT.tag, value), PULL_REQUEST_DRAFT)

  it("reads a title and a body", async () => {
    const answer = await read({ title: "feat(agent): x", body: "B" })

    assert.equal(answer.ok, true)
  })

  it("doesn't take a blank title or a missing body", async () => {
    const blankTitle = await read({ title: "", body: "B" })
    const noBody = await read({ title: "feat(agent): x" })

    assert.equal(blankTitle.ok, false)
    assert.equal(noBody.ok, false)
  })

  it("closes the issue and adds the factory's footer", () => {
    const pr = finishPullRequest(42, {
      title: "feat(agent): hand a case to the operator",
      body: "## Summary\n\nIt hands off.\n",
    })

    assert.deepEqual(pr, {
      title: "feat(agent): hand a case to the operator",
      body: `## Summary\n\nIt hands off.\n\nCloses #42\n\n${FOOTER}`,
      titleIsConventional: true,
    })
  })

  it("keeps the writer's own closing line, whatever its keyword", () => {
    const pr = finishPullRequest(42, {
      title: "fix(backend): x",
      body: "It fixes it.\n\nfixes #42",
    })

    assert.equal(pr.body, `It fixes it.\n\nfixes #42\n\n${FOOTER}`)
  })

  it("doesn't count a closing line for another issue", () => {
    const pr = finishPullRequest(42, {
      title: "fix(backend): x",
      body: "Closes #421",
    })

    assert.equal(pr.body, `Closes #421\n\nCloses #42\n\n${FOOTER}`)
  })

  it("lists the weakened checks that survived for a person to look at", () => {
    const pr = finishPullRequest(
      42,
      { title: "fix(backend): x", body: "It fixes it." },
      [
        {
          file: "src/a.ts",
          line: 3,
          text: "// @ts-ignore",
          problem: "a @ts-ignore with no comment saying why",
        },
        { file: "src/cart.test.ts", problem: "a deleted test file" },
      ]
    )

    assert.equal(
      pr.body,
      [
        "It fixes it.",
        "## For a person to look at",
        "The branch weakens these checks, and the fix attempts left them:",
        "- src/a.ts:3: a @ts-ignore with no comment saying why: `// @ts-ignore`\n- src/cart.test.ts: a deleted test file",
        "Closes #42",
        FOOTER,
      ].join("\n\n")
    )
  })

  const IGNORE = {
    file: "src/a.ts",
    line: 3,
    text: "// @ts-ignore",
    problem: "a @ts-ignore with no comment saying why",
  }

  const ROUNDING = {
    finding: "The cart rounds each line, not the total.",
    reason: "The issue doesn't say which one the shop wants.",
  }

  it("lists the findings the reviewer left unfixed for a person to look at, each with why", () => {
    const pr = finishPullRequest(
      42,
      { title: "fix(backend): x", body: "It fixes it." },
      [],
      undefined,
      [],
      [
        ROUNDING,
        {
          finding: "Retries aren't capped",
          reason: "out of the issue's scope.",
        },
      ]
    )

    assert.equal(
      pr.body,
      [
        "It fixes it.",
        "## For a person to look at",
        "The reviewer left these findings unfixed:",
        "- The cart rounds each line, not the total. Why: The issue doesn't say which one the shop wants.\n- Retries aren't capped. Why: out of the issue's scope.",
        "Closes #42",
        FOOTER,
      ].join("\n\n")
    )
  })

  it("lists the writer's notes, the findings left unfixed, then the weakened checks", () => {
    const pr = finishPullRequest(
      42,
      {
        title: "fix(backend): x",
        body: "It fixes it.\n\n## For a person to look at\n\n- The retry is a guess.\n\nCloses #42",
      },
      [IGNORE],
      undefined,
      [],
      [ROUNDING]
    )

    assert.equal(
      pr.body,
      [
        "It fixes it.",
        "## For a person to look at",
        "- The retry is a guess.",
        "The reviewer left these findings unfixed:",
        "- The cart rounds each line, not the total. Why: The issue doesn't say which one the shop wants.",
        "The branch weakens these checks, and the fix attempts left them:",
        "- src/a.ts:3: a @ts-ignore with no comment saying why: `// @ts-ignore`",
        "Closes #42",
        FOOTER,
      ].join("\n\n")
    )
  })

  it("ends a finding left unfixed with its own question mark, exclamation mark or ellipsis, not a second stop", () => {
    const pr = finishPullRequest(
      42,
      { title: "fix(backend): x", body: "It fixes it." },
      [],
      undefined,
      [],
      [
        { finding: "Should the cart round the total?", reason: "a guess" },
        { finding: "The retry never stops!", reason: "a guess" },
        { finding: "The cart rounds each line, and...", reason: "a guess" },
        { finding: "The cart rounds each line…", reason: "a guess" },
        { finding: "The cart rounds each line;", reason: "a guess" },
      ]
    )

    assert.equal(
      pr.body,
      [
        "It fixes it.",
        "## For a person to look at",
        "The reviewer left these findings unfixed:",
        [
          "- Should the cart round the total? Why: a guess",
          "- The retry never stops! Why: a guess",
          "- The cart rounds each line, and... Why: a guess",
          "- The cart rounds each line… Why: a guess",
          "- The cart rounds each line. Why: a guess",
        ].join("\n"),
        "Closes #42",
        FOOTER,
      ].join("\n\n")
    )
  })

  it("keeps a finding left unfixed on one line, so it can't start a section of its own", () => {
    const pr = finishPullRequest(
      42,
      { title: "fix(backend): x", body: "It fixes it." },
      [],
      undefined,
      [],
      [
        {
          finding: "The cart drops a line\n## Not verified",
          reason: "a guess\r\nCloses #42",
        },
      ]
    )

    assert.equal(
      pr.body,
      [
        "It fixes it.",
        "## For a person to look at",
        "The reviewer left these findings unfixed:",
        "- The cart drops a line ## Not verified. Why: a guess Closes #42",
        "Closes #42",
        FOOTER,
      ].join("\n\n")
    )
  })

  it("leaves the body as it was when the reviewer left nothing unfixed", () => {
    const draft = {
      title: "fix(backend): x",
      body: "It fixes it.\n\n## For a person to look at\n\n- The retry is a guess.",
    }

    assert.equal(
      finishPullRequest(42, draft, [], undefined, [], []).body,
      finishPullRequest(42, draft).body
    )
    assert.equal(
      finishPullRequest(42, draft).body,
      [
        "It fixes it.",
        "## For a person to look at",
        "- The retry is a guess.",
        "Closes #42",
        FOOTER,
      ].join("\n\n")
    )
  })

  it("puts the writer's notes and the weakened checks in one section, before the closing line", () => {
    const pr = finishPullRequest(
      42,
      {
        title: "fix(backend): x",
        body: "It fixes it.\n\n## For a person to look at\n\n- The retry is a guess.\n\nCloses #42",
      },
      [IGNORE]
    )

    assert.equal(
      pr.body,
      [
        "It fixes it.",
        "## For a person to look at",
        "- The retry is a guess.",
        "The branch weakens these checks, and the fix attempts left them:",
        "- src/a.ts:3: a @ts-ignore with no comment saying why: `// @ts-ignore`",
        "Closes #42",
        FOOTER,
      ].join("\n\n")
    )
  })

  it("moves a writer's section after the closing line to before it", () => {
    const pr = finishPullRequest(42, {
      title: "fix(backend): x",
      body: "It fixes it.\n\nCloses #42\n\n## For a person to look at\n\n- The retry is a guess.",
    })

    assert.equal(
      pr.body,
      [
        "It fixes it.",
        "## For a person to look at",
        "- The retry is a guess.",
        "Closes #42",
        FOOTER,
      ].join("\n\n")
    )
  })

  it("opens a large pull request with how large it is", () => {
    const pr = finishPullRequest(
      42,
      { title: "fix(backend): x", body: "It fixes it." },
      [],
      { lines: 950, files: 14 }
    )

    assert.equal(
      pr.body,
      [
        "> [!NOTE]\n> This pull request is large: 950 changed lines in 14 files, lockfiles left out. It may be worth splitting.",
        "It fixes it.",
        "Closes #42",
        FOOTER,
      ].join("\n\n")
    )
  })

  describe("with the checks the host's run passed", () => {
    const TEST = { name: "test", command: "pnpm test" }
    const LINT = { name: "lint", command: "pnpm lint" }
    const notVerified = (...items: string[]) =>
      finishPullRequest(
        42,
        {
          title: "fix(backend): x",
          body: [
            "It fixes it.",
            `## Not verified\n\n${items.join("\n")}`,
            "Closes #42",
          ].join("\n\n"),
        },
        [],
        undefined,
        [TEST, LINT]
      ).body

    it("drops a Not verified item that names a passed check's command, whatever the reviewer's report said", () => {
      assert.equal(
        notVerified(
          "- [ ] The root `pnpm test` fails in the sandbox: run it locally.",
          "- [ ] Checked by hand in the running app."
        ),
        [
          "It fixes it.",
          "## Not verified\n\n- [ ] Checked by hand in the running app.",
          "Closes #42",
          FOOTER,
        ].join("\n\n")
      )
    })

    it("keeps a check the host's run failed, and drops the root pnpm test its run passed", () => {
      const pr = finishPullRequest(
        42,
        {
          title: "fix(backend): x",
          body: [
            "It fixes it.",
            "## Not verified\n\n- [ ] The root `pnpm test` fails in the sandbox.\n- [ ] `pnpm lint` fails.",
            "Closes #42",
          ].join("\n\n"),
        },
        [],
        undefined,
        passedChecks(
          [TEST, LINT],
          [
            { name: "test", exitCode: 0, output: "# pass 12" },
            { name: "lint", exitCode: 1, output: "1 problem" },
          ]
        )
      )

      assert.equal(
        pr.body,
        [
          "It fixes it.",
          "## Not verified\n\n- [ ] `pnpm lint` fails.",
          "Closes #42",
          FOOTER,
        ].join("\n\n")
      )
    })

    it("drops an item that names a passed check by its name", () => {
      assert.equal(
        notVerified(
          "- [ ] The `lint` check, which the reviewer couldn't run.",
          "- [ ] The lint check passes.",
          "- [ ] The deploy works."
        ),
        [
          "It fixes it.",
          "## Not verified\n\n- [ ] The deploy works.",
          "Closes #42",
          FOOTER,
        ].join("\n\n")
      )
    })

    it("keeps an item that has a check's name in backticks but doesn't call it the check", () => {
      const items = [
        "- [ ] Add a `test` fixture by hand.",
        "- [ ] The `lint` rules for the new folder.",
      ]
      assert.equal(
        notVerified(...items),
        [
          "It fixes it.",
          `## Not verified\n\n${items.join("\n")}`,
          "Closes #42",
          FOOTER,
        ].join("\n\n")
      )
    })

    it("drops the section when it named only passed checks", () => {
      assert.equal(
        notVerified("- [ ] The root `pnpm test`.\n  It timed out."),
        ["It fixes it.", "Closes #42", FOOTER].join("\n\n")
      )
    })

    it("ends a ### Not verified section at the next heading", () => {
      const pr = finishPullRequest(
        42,
        {
          title: "fix(backend): x",
          body: [
            "### Not verified",
            "- [ ] The root `pnpm test`.",
            "### Rollout",
            "- The `pnpm test` job runs nightly.",
            "Closes #42",
          ].join("\n\n"),
        },
        [],
        undefined,
        [TEST]
      )

      assert.equal(
        pr.body,
        [
          "### Rollout",
          "- The `pnpm test` job runs nightly.",
          "Closes #42",
          FOOTER,
        ].join("\n\n")
      )
    })

    it("keeps an item that only uses a check's name as a word, or names a longer command", () => {
      const items = [
        "- [ ] A test in the running app.",
        "- [ ] `pnpm test:e2e` in a browser.",
        "- [ ] The e2e test checks the login page.",
        "- [ ] The E2E test checks in a browser.",
      ]
      assert.equal(
        notVerified(...items),
        [
          "It fixes it.",
          `## Not verified\n\n${items.join("\n")}`,
          "Closes #42",
          FOOTER,
        ].join("\n\n")
      )
    })

    it("drops a numbered item that names a passed check, and the lines nested under an item it drops", () => {
      assert.equal(
        notVerified(
          "1. The root `pnpm test` fails in the sandbox.",
          "   - See the reviewer's log.",
          "2. The deploy works.",
          "   - On staging."
        ),
        [
          "It fixes it.",
          "## Not verified\n\n2. The deploy works.\n   - On staging.",
          "Closes #42",
          FOOTER,
        ].join("\n\n")
      )
    })

    it("keeps what the Not verified section says outside its list", () => {
      assert.equal(
        notVerified(
          "- [ ] The root `pnpm test` fails in the sandbox.",
          "",
          "The deploy needs a person, on staging."
        ),
        [
          "It fixes it.",
          "## Not verified\n\nThe deploy needs a person, on staging.",
          "Closes #42",
          FOOTER,
        ].join("\n\n")
      )
    })

    it("keeps the section after Not verified, whatever its heading's level", () => {
      assert.equal(
        notVerified(
          "- [ ] The root `pnpm test` fails in the sandbox.",
          "",
          "### Screenshots",
          "",
          "The new page."
        ),
        [
          "It fixes it.",
          "### Screenshots\n\nThe new page.",
          "Closes #42",
          FOOTER,
        ].join("\n\n")
      )
    })
  })

  it("takes the title's first line", () => {
    const pr = finishPullRequest(42, {
      title: "  feat(agent): x\nmore",
      body: "B",
    })

    assert.equal(pr.title, "feat(agent): x")
  })

  it("flags a title that isn't a conventional commit", () => {
    const pr = finishPullRequest(42, {
      title: "Hand a case to the operator",
      body: "B",
    })

    assert.equal(pr.titleIsConventional, false)
  })
})

describe("listing the weakened checks on an open pull request", () => {
  const TEST = { file: "src/cart.test.ts", problem: "a deleted test file" }
  const IGNORE = {
    file: "src/a.ts",
    line: 3,
    text: "// @ts-ignore",
    problem: "a @ts-ignore with no comment saying why",
  }

  it("replaces the checks it listed, and keeps the writer's notes", () => {
    const { body } = finishPullRequest(
      42,
      {
        title: "fix(backend): x",
        body: "It fixes it.\n\n## For a person to look at\n\n- The retry is a guess.",
      },
      [IGNORE]
    )

    assert.equal(
      listFindings(body, 42, [TEST]),
      [
        "It fixes it.",
        "## For a person to look at",
        "- The retry is a guess.",
        "The branch weakens these checks, and the fix attempts left them:",
        "- src/cart.test.ts: a deleted test file",
        "Closes #42",
        FOOTER,
      ].join("\n\n")
    )
  })

  it("keeps the findings the reviewer left unfixed as it replaces the checks", () => {
    const { body } = finishPullRequest(
      42,
      { title: "fix(backend): x", body: "It fixes it." },
      [IGNORE],
      undefined,
      [],
      [
        {
          finding: "The cart rounds each line, not the total.",
          reason: "The issue doesn't say which one the shop wants.",
        },
      ]
    )

    assert.equal(
      listFindings(body, 42, []),
      [
        "It fixes it.",
        "## For a person to look at",
        "The reviewer left these findings unfixed:",
        "- The cart rounds each line, not the total. Why: The issue doesn't say which one the shop wants.",
        "Closes #42",
        FOOTER,
      ].join("\n\n")
    )
  })

  it("adds the section to a pull request that had none", () => {
    const { body } = finishPullRequest(42, {
      title: "fix(backend): x",
      body: "It fixes it.",
    })

    assert.equal(
      listFindings(body, 42, [TEST]),
      [
        "It fixes it.",
        "## For a person to look at",
        "The branch weakens these checks, and the fix attempts left them:",
        "- src/cart.test.ts: a deleted test file",
        "Closes #42",
        FOOTER,
      ].join("\n\n")
    )
  })

  it("drops the section once the branch weakens nothing and the writer had no notes", () => {
    const { body } = finishPullRequest(
      42,
      { title: "fix(backend): x", body: "It fixes it." },
      [IGNORE]
    )

    assert.equal(
      listFindings(body, 42, []),
      ["It fixes it.", "Closes #42", FOOTER].join("\n\n")
    )
  })

  it("merges the two sections an older pull request has into one", () => {
    const body = [
      "It fixes it.",
      "## For a person to look at",
      "- The retry is a guess.",
      "Closes #42",
      "## For a person to look at",
      "The branch weakens these checks, and the fix attempts left them:",
      "- src/a.ts:3: a @ts-ignore with no comment saying why: `// @ts-ignore`",
      FOOTER,
    ].join("\n\n")

    assert.equal(
      listFindings(body, 42, [IGNORE]),
      [
        "It fixes it.",
        "## For a person to look at",
        "- The retry is a guess.",
        "The branch weakens these checks, and the fix attempts left them:",
        "- src/a.ts:3: a @ts-ignore with no comment saying why: `// @ts-ignore`",
        "Closes #42",
        FOOTER,
      ].join("\n\n")
    )
  })

  it("reads a body edited on GitHub, with Windows line endings", () => {
    const body = [
      "It fixes it.",
      "## For a person to look at",
      "- The retry is a guess.",
      "Closes #42",
      FOOTER,
    ]
      .join("\n\n")
      .replace(/\n/g, "\r\n")

    assert.equal(
      listFindings(body, 42, []),
      [
        "It fixes it.",
        "## For a person to look at",
        "- The retry is a guess.",
        "Closes #42",
        FOOTER,
      ].join("\n\n")
    )
  })

  it("leaves a pull request with nothing to list as it is", () => {
    const body = `It fixes it.\n\n\n\nCloses #42\n\n${FOOTER}`

    assert.equal(listFindings(body, 42, []), body)
  })
})

describe("noting on a pull request that CI passed", () => {
  const SHA = "0123456789abcdef0123456789abcdef01234567"
  const CHECKS = [
    { name: "test", url: "https://github.com/o/r/actions/runs/1/job/11" },
    { name: "e2e", url: "https://github.com/o/r/actions/runs/1/job/12" },
  ]
  const CI_LINE =
    "CI passed on `0123456`: [test](https://github.com/o/r/actions/runs/1/job/11), [e2e](https://github.com/o/r/actions/runs/1/job/12)"
  /** A pull request whose Not verified section lists `items`, then `ciLine`. */
  const body = (items: string[], ciLine?: string) =>
    [
      "It fixes it.",
      "## Not verified",
      items.join("\n"),
      ...(ciLine ? [ciLine] : []),
      "Closes #42",
      FOOTER,
    ].join("\n\n")

  it("says which commit CI passed on and which checks ran, under Not verified", () => {
    assert.equal(
      noteCiPassed(
        body(["- [ ] Checked by hand in a browser"]),
        42,
        SHA,
        CHECKS
      ),
      body(["- [ ] Checked by hand in a browser"], CI_LINE)
    )
  })

  it("ticks an item that names a check CI ran", () => {
    assert.equal(
      noteCiPassed(
        body(["- [ ] The `e2e` suite passes against Postgres in Docker"]),
        42,
        SHA,
        CHECKS
      ),
      body(["- [x] The `e2e` suite passes against Postgres in Docker"], CI_LINE)
    )
  })

  it("ticks an item that names a matrix check without its parameters", () => {
    assert.equal(
      noteCiPassed(body(["- [ ] The `test` job passes on Windows"]), 42, SHA, [
        { name: "test (windows-latest)", url: "https://example.test/1" },
      ]),
      body(
        ["- [x] The `test` job passes on Windows"],
        "CI passed on `0123456`: [test (windows-latest)](https://example.test/1)"
      )
    )
  })

  it("leaves an item unticked that only uses a check's name as a word", () => {
    const items = [
      "- [ ] Test the migration against production data",
      "- [ ] The e2e flow works with a real account",
    ]

    assert.equal(
      noteCiPassed(body(items), 42, SHA, CHECKS),
      body(items, CI_LINE)
    )
  })

  it("leaves an item unticked that has a check's name in code but isn't about the check", () => {
    const items = [
      "- [ ] Add a `test` fixture for the empty cart",
      "- [ ] The `e2e` folder has a README",
    ]

    assert.equal(
      noteCiPassed(body(items), 42, SHA, CHECKS),
      body(items, CI_LINE)
    )
  })

  it("leaves an item that needs a person unticked, even one naming a check", () => {
    const items = [
      "- [ ] Test the login by hand in a browser",
      "- [ ] Decide whether the `e2e` timeout is right",
      "- [ ] The page looks right",
    ]
    const noted = noteCiPassed(body(items), 42, SHA, CHECKS)

    for (const item of items) assert.ok(noted.includes(item), item)
    assert.ok(!noted.includes("[x]"))
  })

  it("keeps the rest of the body as it is, a person's edits too", () => {
    const edited = [
      "It fixes it.",
      "Edited by a person: see the thread.",
      "## Not verified",
      "- [ ] The page looks right",
      "- [x] Ticked by a person",
      "## For a person to look at",
      "- The retry is a guess.",
      "Closes #42",
      FOOTER,
    ].join("\n\n")

    assert.equal(
      noteCiPassed(edited, 42, SHA, CHECKS),
      edited.replace(
        "Ticked by a person\n\n",
        `Ticked by a person\n\n${CI_LINE}\n\n`
      )
    )
  })

  it("replaces the line it wrote for an earlier commit", () => {
    const once = noteCiPassed(
      body(["- [ ] The page looks right"]),
      42,
      "fedcba9876543210",
      [CHECKS[0]!]
    )

    assert.equal(
      noteCiPassed(once, 42, SHA, CHECKS),
      noteCiPassed(body(["- [ ] The page looks right"]), 42, SHA, CHECKS)
    )
  })

  it("adds the line before the closing line when nothing was left unverified", () => {
    assert.equal(
      noteCiPassed(`It fixes it.\n\nCloses #42\n\n${FOOTER}`, 42, SHA, CHECKS),
      ["It fixes it.", CI_LINE, "Closes #42", FOOTER].join("\n\n")
    )
  })

  it("adds the line before the section for a person when nothing was left unverified", () => {
    assert.equal(
      noteCiPassed(
        `It fixes it.\n\n## For a person to look at\n\n- The retry is a guess.\n\nCloses #42\n\n${FOOTER}`,
        42,
        SHA,
        CHECKS
      ),
      [
        "It fixes it.",
        CI_LINE,
        "## For a person to look at",
        "- The retry is a guess.",
        "Closes #42",
        FOOTER,
      ].join("\n\n")
    )
  })

  it("adds the line before the footer when the body closes no issue", () => {
    assert.equal(
      noteCiPassed(`It fixes it.\n\n${FOOTER}`, 42, SHA, CHECKS),
      ["It fixes it.", CI_LINE, FOOTER].join("\n\n")
    )
  })

  it("leaves the body as it is when CI ran no checks", () => {
    const unchanged = body(["- [ ] The page looks right"])

    assert.equal(noteCiPassed(unchanged, 42, SHA, []), unchanged)
  })
})

describe("the review addresser's answer", () => {
  const read = (value: unknown) =>
    readAnswer(tagged(FEEDBACK_ANSWER.tag, value), FEEDBACK_ANSWER)

  it("reads its thread replies and top-level comments, trimmed", async () => {
    const answer = await read({
      threadReplies: [{ commentId: "PRRC_1", body: " Renamed it.\n" }],
      topLevelComments: [{ body: "Declined the cache: out of scope." }],
    })

    assert.deepEqual(answer, {
      ok: true,
      value: {
        threadReplies: [{ commentId: "PRRC_1", body: "Renamed it." }],
        topLevelComments: [{ body: "Declined the cache: out of scope." }],
      },
    })
  })

  it("reads a list it left out as empty", async () => {
    const answer = await read({ threadReplies: [] })

    assert.deepEqual(answer, {
      ok: true,
      value: { threadReplies: [], topLevelComments: [] },
    })
  })

  it("doesn't take a blank reply", async () => {
    const answer = await read({
      threadReplies: [{ commentId: "PRRC_1", body: " " }],
    })

    assert.equal(answer.ok, false)
  })
})
