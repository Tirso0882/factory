// Writes the report of the public config API, api/factory.api.md: what
// index.mts exports and the types they reference, by API Extractor.
//
//   npm run api:report   write the report after changing the public API
//   npm run api:check    fail when the code no longer matches the report
//
// The report makes a config change visible in a pull request's diff, so the
// reviewer can tell a breaking one (.factory/standards.md).

import { Extractor, ExtractorConfig } from "@microsoft/api-extractor"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import ts from "typescript"

/** Where the report lives, relative to the project. */
export const REPORT_FOLDER = "api"
const REPORT_NAME = "factory"

export type ApiReportResult = { ok: true } | { ok: false; message: string }

/**
 * Writes the report of `folder`'s index.mts, or with `check` compares the
 * code to the committed report and leaves the report alone.
 */
export async function apiReport(
  folder: string,
  { check }: { check: boolean }
): Promise<ApiReportResult> {
  const temp = await mkdtemp(join(tmpdir(), "factory-api-"))
  try {
    const declarations = join(temp, "declarations")
    const failure = emitDeclarations(folder, declarations)
    if (failure) return { ok: false, message: failure }

    const config = ExtractorConfig.prepare({
      configObjectFullPath: join(folder, "api-extractor.json"),
      packageJsonFullPath: join(folder, "package.json"),
      configObject: {
        projectFolder: folder,
        mainEntryPointFilePath: join(declarations, "index.d.mts"),
        newlineKind: "lf",
        compiler: {
          overrideTsconfig: {
            compilerOptions: {
              target: "ES2023",
              module: "NodeNext",
              moduleResolution: "NodeNext",
              types: [],
              strict: true,
              skipLibCheck: true,
            },
            files: [join(declarations, "index.d.mts")],
          },
        },
        apiReport: {
          enabled: true,
          reportFileName: REPORT_NAME,
          reportFolder: join(folder, REPORT_FOLDER),
          reportTempFolder: join(temp, "report"),
          // The types the exports reference belong in the report too, or
          // removing a field from one wouldn't show.
          includeForgottenExports: true,
        },
        docModel: { enabled: false },
        dtsRollup: { enabled: false },
        tsdocMetadata: { enabled: false },
      },
    })

    if (!check) await mkdir(join(folder, REPORT_FOLDER), { recursive: true })
    const result = Extractor.invoke(config, {
      localBuild: !check,
      messageCallback: (message) => {
        // A changed report is this script's own failure, said below, and
        // the preamble naming the TypeScript version is noise.
        if (
          message.messageId === "console-api-report-not-copied" ||
          message.messageId === "console-preamble"
        ) {
          message.handled = true
        }
      },
    })
    const report = `${REPORT_FOLDER}/${REPORT_NAME}.api.md`
    if (check && result.apiReportChanged) {
      return {
        ok: false,
        message: `The public API no longer matches ${report}. Run \`npm run api:report\` and commit the report.`,
      }
    }
    if (!result.succeeded) {
      return { ok: false, message: `API Extractor couldn't write ${report}.` }
    }
    return { ok: true }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

/**
 * Emits index.mts's declarations with the project's own compiler options,
 * since API Extractor reads declarations, not sources. Returns the compiler's
 * errors, if any.
 */
function emitDeclarations(folder: string, outDir: string): string | undefined {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    join(folder, "tsconfig.json"),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} }
  )
  if (!parsed) return `Can't read ${join(folder, "tsconfig.json")}.`
  const program = ts.createProgram([join(folder, "index.mts")], {
    ...parsed.options,
    noEmit: false,
    declaration: true,
    emitDeclarationOnly: true,
    rootDir: folder,
    outDir,
  })
  const emitted = program.emit()
  const diagnostics = [
    ...ts.getPreEmitDiagnostics(program),
    ...emitted.diagnostics,
  ]
  if (diagnostics.length === 0) return undefined
  return ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => folder,
    getNewLine: () => "\n",
  })
}

if (import.meta.main) {
  const result = await apiReport(process.cwd(), {
    check: process.argv.includes("--check"),
  })
  if (!result.ok) {
    console.error(result.message)
    process.exitCode = 1
  }
}
