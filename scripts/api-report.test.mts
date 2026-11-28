import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, it } from "node:test"
import { apiReport } from "./api-report.mts"

// A project shaped like the factory: index.mts re-exports from a module that
// also has an internal export, and a type that index.mts doesn't export.
const config = `export interface Config {
  name: string
  retries?: number
  output?: Buffer
  // How a declaration names a package's type it infers.
  version?: import("semver").SemVer
  host?: Host
}

type Host = {
  home: string
  repoRoot: string
}

export const LOCKFILE = "package-lock.json"

export function define(config: Config): Config {
  return config
}
`

async function project(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "api-report-"))
  await writeFile(
    join(folder, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2023",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        types: ["node"],
      },
      include: ["*.mts"],
    })
  )
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({ name: "@example/factory", type: "module" })
  )
  await writeFile(
    join(folder, "index.mts"),
    `// The public API.\nexport { define } from "./config.mts"\nexport type { Config } from "./config.mts"\n`
  )
  await writeFile(join(folder, "config.mts"), config)
  // The factory's own dependencies, so a type can come from Node or a package.
  await symlink(
    join(import.meta.dirname, "..", "node_modules"),
    join(folder, "node_modules")
  )
  return folder
}

describe("apiReport", () => {
  let folder: string
  before(async () => {
    folder = await project()
    assert.deepEqual(await apiReport(folder, { check: false }), { ok: true })
  })
  after(() => rm(folder, { recursive: true, force: true }))

  it("writes what index.mts exports, and not the internal exports", async () => {
    const report = await readFile(join(folder, "api/factory.api.md"), "utf8")
    assert.match(report, /export interface Config \{/)
    assert.match(report, /retries\?: number;/)
    assert.match(report, /output\?: Buffer;/)
    assert.match(report, /import \{ SemVer \} from 'semver';/)
    assert.match(report, /type Host = \{/)
    assert.match(report, /repoRoot: string;/)
    assert.match(report, /export function define\(config: Config\): Config;/)
    assert.doesNotMatch(report, /LOCKFILE/)
  })

  it("passes the check when the code matches the report", async () => {
    assert.deepEqual(await apiReport(folder, { check: true }), { ok: true })
  })

  it("passes the check when only internal code changes", async () => {
    await writeFile(
      join(folder, "config.mts"),
      config.replace('"package-lock.json"', '"pnpm-lock.yaml"')
    )
    assert.deepEqual(await apiReport(folder, { check: true }), { ok: true })
  })

  it("fails the check when an exported type loses a field, naming the fix", async () => {
    await writeFile(
      join(folder, "config.mts"),
      config.replace("  retries?: number\n", "")
    )
    assert.deepEqual(await apiReport(folder, { check: true }), {
      ok: false,
      message:
        "The public API no longer matches api/factory.api.md. Run `npm run api:report` and commit the report.",
    })
    // The check leaves the committed report alone.
    const report = await readFile(join(folder, "api/factory.api.md"), "utf8")
    assert.match(report, /retries\?: number;/)
  })

  it("passes the check again once the report is rewritten", async () => {
    assert.deepEqual(await apiReport(folder, { check: false }), { ok: true })
    assert.deepEqual(await apiReport(folder, { check: true }), { ok: true })
    const report = await readFile(join(folder, "api/factory.api.md"), "utf8")
    assert.doesNotMatch(report, /retries/)
  })

  it("fails the check when a type an export references loses a field", async () => {
    await writeFile(
      join(folder, "config.mts"),
      config
        .replace("  retries?: number\n", "")
        .replace("  repoRoot: string\n", "")
    )
    assert.deepEqual(await apiReport(folder, { check: true }), {
      ok: false,
      message:
        "The public API no longer matches api/factory.api.md. Run `npm run api:report` and commit the report.",
    })
  })
})
