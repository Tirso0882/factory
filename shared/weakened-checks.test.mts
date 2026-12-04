import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { weakenedChecks } from "./weakened-checks.mts"

/** A diff that adds `lines` to `file`, from line 1 of a new file. */
const added = (file: string, ...lines: string[]) =>
  [
    `diff --git a/${file} b/${file}`,
    "new file mode 100644",
    "index 0000000..1111111",
    "--- /dev/null",
    `+++ b/${file}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ].join("\n")

describe("weakenedChecks", () => {
  it("finds an eslint-disable with no comment saying why, by file and line", () => {
    const diff = added(
      "src/a.ts",
      "const a = 1",
      "// eslint-disable-next-line no-console",
      "console.log(a)"
    )
    assert.deepEqual(weakenedChecks(diff), [
      {
        file: "src/a.ts",
        line: 2,
        text: "// eslint-disable-next-line no-console",
        problem: "an eslint-disable with no comment saying why",
      },
    ])
  })

  it("passes an eslint-disable whose reason follows -- on its line", () => {
    const diff = added(
      "src/a.ts",
      "// eslint-disable-next-line no-console -- the CLI's output is the log"
    )
    assert.deepEqual(weakenedChecks(diff), [])
  })

  it("passes an eslint-disable with a comment saying why on the line above", () => {
    const diff = added(
      "src/a.ts",
      "// The CLI's output is the log.",
      "// eslint-disable-next-line no-console"
    )
    assert.deepEqual(weakenedChecks(diff), [])
  })

  it("passes a suppression explained by a line the branch didn't change", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -10,2 +10,3 @@",
      " // The CLI's output is the log.",
      "+// eslint-disable-next-line no-console",
      " console.log(a)",
    ].join("\n")
    assert.deepEqual(weakenedChecks(diff), [])
  })

  it("doesn't take code, or another suppression, on the line above as a reason", () => {
    const diff = added(
      "src/a.ts",
      "const a = 1 // eslint-disable-line no-unused-vars",
      "// eslint-disable-next-line no-console",
      "console.log(a)"
    )
    assert.deepEqual(
      weakenedChecks(diff).map(({ line }) => line),
      [1, 2]
    )
  })

  const suppressions: [string, string, string, string, string][] = [
    [
      "a @ts-ignore",
      "a @ts-ignore with no comment saying why",
      "src/a.ts",
      "// @ts-ignore",
      "// @ts-ignore: the generated types lag the API",
    ],
    [
      "a @ts-expect-error",
      "a @ts-expect-error with no comment saying why",
      "src/a.ts",
      "// @ts-expect-error",
      "// @ts-expect-error the test passes a wrong type on purpose",
    ],
    [
      "a # type: ignore",
      "a # type: ignore with no comment saying why",
      "app/a.py",
      "x = load()  # type: ignore[attr-defined]",
      "x = load()  # type: ignore[attr-defined]  # the stubs lack load",
    ],
    [
      "a # noqa",
      "a # noqa with no comment saying why",
      "app/a.py",
      "import os  # noqa: F401, E402",
      "import os  # noqa: F401 re-exported for the plugins",
    ],
  ]
  for (const [name, problem, file, bare, why] of suppressions) {
    it(`finds ${name} with no comment saying why`, () => {
      assert.deepEqual(weakenedChecks(added(file, bare)), [
        {
          file,
          line: 1,
          text: bare,
          problem,
        },
      ])
    })

    it(`passes ${name} that says why on its line`, () => {
      assert.deepEqual(weakenedChecks(added(file, why)), [])
    })

    it(`passes ${name} with a comment saying why on the line above`, () => {
      const above = file.endsWith(".py")
        ? "# load comes from a plugin."
        : "// The generated types lag the API."
      assert.deepEqual(weakenedChecks(added(file, above, bare)), [])
    })
  }

  it("finds each suppression a line adds", () => {
    const diff = added("app/a.py", "x = load()  # type: ignore  # noqa")
    assert.deepEqual(
      weakenedChecks(diff).map(({ problem }) => problem),
      [
        "a # type: ignore with no comment saying why",
        "a # noqa with no comment saying why",
      ]
    )
  })

  it("finds a # NOQA in capitals", () => {
    assert.equal(
      weakenedChecks(added("app/a.py", "import os  # NOQA")).length,
      1
    )
  })

  const tests: [string, string, string][] = [
    ["a skipped test", "src/a.test.ts", 'it.skip("adds", () => {})'],
    ["a skipped test", "src/a.spec.js", 'describe.skip("cart", () => {})'],
    ["a skipped test", "test/cart.test.mjs", 'xit("adds", () => {})'],
    ["a skipped test", "__tests__/cart.js", 'xdescribe("cart", () => {})'],
    [
      "a skipped test",
      "tests/test_cart.py",
      '@pytest.mark.skip(reason="slow")',
    ],
    ["a focused test", "src/a.test.ts", 'it.only("adds", () => {})'],
    ["a focused test", "src/a.test.ts", 'test.only("adds", () => {})'],
    ["a skipped test", "shared/a.test.mts", 't.skip("needs a network")'],
    ["a skipped test", "shared/a.test.mts", "ctx.skip()"],
    [
      "a skipped test",
      "shared/a.test.mts",
      'it("adds", { skip: true }, () => {})',
    ],
    [
      "a skipped test",
      "shared/a.test.mts",
      'it("adds", { skip: "flaky on CI" }, () => {})',
    ],
    [
      "a focused test",
      "shared/a.test.mts",
      'it("adds", { only: true }, () => {})',
    ],
  ]
  for (const [problem, file, text] of tests) {
    it(`finds ${problem} in ${file}: ${text}`, () => {
      assert.deepEqual(weakenedChecks(added(file, text)), [
        { file, line: 1, text, problem },
      ])
    })

    it(`finds ${problem} even with a comment saying why: ${text}`, () => {
      const why = file.endsWith(".py")
        ? "# Flaky upstream."
        : "// Flaky upstream."
      assert.equal(weakenedChecks(added(file, why, text)).length, 1)
    })
  }

  it("leaves a .skip( or .only( that isn't a test runner's alone", () => {
    const diff = added(
      "src/iter.test.ts",
      "const rest = lines.skip(1)",
      "const one = pick.only(a)",
      "process.exit(1)"
    )
    assert.deepEqual(weakenedChecks(diff), [])
  })

  it("leaves the skip and only options alone outside a test file", () => {
    const diff = added(
      "src/sync.ts",
      "const options = { skip: true, only: true }"
    )
    assert.deepEqual(weakenedChecks(diff), [])
  })

  it("passes a test whose skip and only options are false", () => {
    const diff = added(
      "shared/a.test.mts",
      'it("adds", { skip: false, only: false }, () => {})'
    )
    assert.deepEqual(weakenedChecks(diff), [])
  })

  it("leaves a directive that no comment starts with alone", () => {
    const diff = added(
      "src/a.ts",
      'const name = "an eslint-disable"',
      'it("finds a @ts-ignore", () => {})'
    )
    assert.deepEqual(weakenedChecks(diff), [])
  })

  it("leaves a directive or a skip in a string alone", () => {
    const diff = added(
      "src/a.test.ts",
      'const line = "// eslint-disable-next-line no-console"',
      "const py = 'x = 1  # type: ignore'",
      'const skip = `it.skip("adds")`'
    )
    assert.deepEqual(weakenedChecks(diff), [])
  })

  it("finds a directive after a string on its line", () => {
    const diff = added(
      "src/a.ts",
      'say("hi") // eslint-disable-line no-console'
    )
    assert.equal(weakenedChecks(diff).length, 1)
  })

  it("leaves documentation alone: no check runs it", () => {
    const diff = added(
      "README.md",
      "Never add `// eslint-disable` or `# noqa` without a reason."
    )
    assert.deepEqual(weakenedChecks(diff), [])
  })

  it("passes a skipif, which skips only where the test can't run", () => {
    const diff = added(
      "tests/test_cart.py",
      '@pytest.mark.skipif(sys.platform == "win32", reason="no fork")'
    )
    assert.deepEqual(weakenedChecks(diff), [])
  })

  it("finds a deleted test file", () => {
    const diff = [
      "diff --git a/src/cart.test.ts b/src/cart.test.ts",
      "deleted file mode 100644",
      "index 1111111..0000000",
      "--- a/src/cart.test.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      '-it("adds", () => {',
      "-})",
    ].join("\n")
    assert.deepEqual(weakenedChecks(diff), [
      { file: "src/cart.test.ts", problem: "a deleted test file" },
    ])
  })

  it("passes a deleted file that isn't a test, and a test file renamed", () => {
    const diff = [
      "diff --git a/src/old.ts b/src/old.ts",
      "deleted file mode 100644",
      "--- a/src/old.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-export const old = 1",
      "diff --git a/src/a.test.ts b/test/a.test.ts",
      "similarity index 100%",
      "rename from src/a.test.ts",
      "rename to test/a.test.ts",
    ].join("\n")
    assert.deepEqual(weakenedChecks(diff), [])
  })

  it("never finds a line the branch removes", () => {
    const diff = [
      "diff --git a/src/a.test.ts b/src/a.test.ts",
      "--- a/src/a.test.ts",
      "+++ b/src/a.test.ts",
      "@@ -1,3 +1,2 @@",
      "-// eslint-disable-next-line no-console",
      '-it.skip("adds", () => {})',
      ' it("adds", () => {})',
      "+// @ts-ignore",
    ].join("\n")
    assert.deepEqual(weakenedChecks(diff), [
      {
        file: "src/a.test.ts",
        line: 2,
        text: "// @ts-ignore",
        problem: "a @ts-ignore with no comment saying why",
      },
    ])
  })

  it("reads a removed -- line or an added ++ line as a line, not a file", () => {
    const diff = [
      "diff --git a/db/a.sql b/db/a.sql",
      "--- a/db/a.sql",
      "+++ b/db/a.sql",
      "@@ -1,2 +1,3 @@",
      "--- an old note",
      "+++ a new note",
      " select 1;",
      "+// @ts-ignore",
    ].join("\n")
    assert.deepEqual(
      weakenedChecks(diff).map(({ file, line }) => `${file}:${line}`),
      ["db/a.sql:3"]
    )
  })

  it("doesn't take code after a block comment's end as its reason", () => {
    const diff = added("src/a.ts", "/* eslint-disable-line */ console.log(a)")
    assert.equal(weakenedChecks(diff).length, 1)
  })

  it("names a file whose path has a space without git's trailing tab", () => {
    const diff = [
      "diff --git a/src/my file.ts b/src/my file.ts",
      "--- a/src/my file.ts\t",
      "+++ b/src/my file.ts\t",
      "@@ -1 +1,2 @@",
      " const a = 1",
      "+// @ts-ignore",
    ].join("\n")
    assert.deepEqual(
      weakenedChecks(diff).map(({ file }) => file),
      ["src/my file.ts"]
    )
  })

  it("never finds a line in a lockfile", () => {
    for (const lockfile of [
      "package-lock.json",
      "web/pnpm-lock.yaml",
      "yarn.lock",
      "uv.lock",
      "Cargo.lock",
      "go.sum",
    ]) {
      const diff = added(lockfile, '"resolved": "x/eslint-disable-1.0.tgz"')
      assert.deepEqual(weakenedChecks(diff), [], lockfile)
    }
  })

  it("names the rule list as no reason", () => {
    const diff = added(
      "src/a.ts",
      "/* eslint-disable no-console, no-debugger */"
    )
    assert.equal(weakenedChecks(diff).length, 1)
  })
})
