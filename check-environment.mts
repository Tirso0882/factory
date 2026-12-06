// Proves the sandbox environment works, without running an agent: it opens
// one sandbox on a throwaway branch, installs it the way an implementer's is,
// then runs the config's probes and checks (.factory/factory.config.mts) and
// the factory's security checks, which always run (shared/factory.mts). With
// `autoMerge` set, it checks the repo allows auto-merge too.
//
// Run it after changing `.factory/factory.config.mts`, the lockfiles or the
// toolchain, and before leaving the factory alone:
//   factory check          # everything
//   factory check --quick  # skip what's marked slow

import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import * as sandcastle from "@ai-hero/sandcastle"
import {
  hostSandbox,
  sandbox,
  setUpSandbox,
  startServices,
  stopServices,
} from "./environment.mts"
import {
  ENV_DUMP_COMMAND,
  type EnvContext,
  classifyEnv,
  parseEnvDump,
  parseEnvFile,
  secretsIn,
} from "./shared/env-leaks.mts"
import { type ResolvedFactory, checkPlan } from "./shared/factory.mts"
import { REPO, ghJson } from "./shared/host.mts"
import {
  type RepoSettings,
  repoAutoMergeProblem,
} from "./shared/auto-merge.mts"
import { MAX_CHECK_OUTPUT_LINES } from "./shared/checks.mts"
import { until } from "./shared/until.mts"

const envFile = (path: string) =>
  existsSync(path) ? parseEnvFile(readFileSync(path, "utf8")) : []

const CANARY_NAME = "FACTORY_CHECK_CANARY"

/**
 * Fail for every variable in the sandbox that shouldn't be there. It prints
 * names and reasons only: the values are the secrets.
 */
const checkEnvLeaks = async (
  box: Pick<sandcastle.Sandbox, "exec">,
  name: string,
  envContext: EnvContext,
  signal: AbortSignal
) => {
  const result = await until(box.exec(ENV_DUMP_COMMAND), signal)
  const env = result.exitCode === 0 ? parseEnvDump(result.stdout) : undefined
  if (!env) {
    console.log(
      `FAIL  ${name} (couldn't read the sandbox's environment, exit ${result.exitCode})`
    )
    return false
  }
  const leaks = classifyEnv(env, envContext)
  if (leaks.length === 0) {
    console.log(`ok    ${name}`)
    return true
  }
  console.log(`FAIL  ${name}`)
  for (const leak of leaks) console.log(`      ${leak.name}: ${leak.reason}`)
  return false
}

/** Whether the repo allows the auto-merge the project's `autoMerge` asks for.
 *  A project that leaves it off has nothing to check. */
const checkAutoMerge = (factory: ResolvedFactory) => {
  if (factory.autoMerge === undefined) return true
  const name = "the repo allows auto-merge"
  let repo: RepoSettings
  try {
    repo = ghJson<RepoSettings>("api", `repos/${REPO}`)
  } catch (error) {
    console.log(`FAIL  ${name} (couldn't read the repo's settings)`)
    console.log(`      ${String(error).split("\n")[0]}`)
    return false
  }
  const problem = repoAutoMergeProblem(factory.autoMerge, repo)
  if (problem === undefined) {
    console.log(`ok    ${name}`)
    return true
  }
  console.log(`FAIL  ${name}`)
  console.log(`      ${problem}`)
  return false
}

/**
 * Check the sandbox of the project at `repoRoot`, whose working directory
 * this must run in: Sandcastle anchors its worktrees there, as it does an
 * agent's. It returns how many checks failed. Once `signal` aborts it
 * rejects with the signal's reason, closing the sandbox.
 */
export const checkEnvironment = async (
  factory: ResolvedFactory,
  repoRoot: string,
  { quick }: { quick: boolean },
  signal: AbortSignal
) => {
  const branch = factory.names.environmentCheckBranch
  const plan = checkPlan(factory, { quick })
  console.log(`Sandbox: ${hostSandbox()}`)

  // Set on the host before the sandbox exists and declared nowhere, so it can
  // only reach the sandbox if Sandcastle passes the host's environment through.
  const canary = `canary-${randomBytes(12).toString("hex")}`
  process.env[CANARY_NAME] = canary

  // What the sandbox may get (the keys of the agent's env files) and what
  // it must not: the host's secret-looking variables and those in the repo's
  // `.env`, which is read here on the host and never copied in.
  const envContext: EnvContext = {
    declared: new Set(factory.agentEnv.declared),
    hostSecrets: new Map([
      ...secretsIn(process.env),
      ...secretsIn(Object.fromEntries(envFile(join(repoRoot, ".env")))),
    ]),
    canary,
  }

  let failed = 0
  if (!checkAutoMerge(factory)) failed++

  try {
    startServices(factory)

    {
      await using box = await sandcastle.createSandbox({
        branch,
        sandbox: sandbox(factory, 1),
      })
      await setUpSandbox(factory, box, signal)
      console.log(`\nSandbox ready at ${box.worktreePath}\n`)

      for (const check of plan) {
        if (check.kind === "env-leaks") {
          if (!(await checkEnvLeaks(box, check.name, envContext, signal)))
            failed++
          continue
        }
        const started = Date.now()
        const result = await until(box.exec(check.command), signal)
        const seconds = ((Date.now() - started) / 1000).toFixed(1)
        if (result.exitCode === 0) {
          console.log(`ok    ${check.name} (${seconds}s)`)
        } else {
          failed++
          console.log(
            `FAIL  ${check.name} (${seconds}s, exit ${result.exitCode})`
          )
          const output = `${result.stdout}\n${result.stderr}`.trim()
          console.log(
            output.split("\n").slice(-MAX_CHECK_OUTPUT_LINES).join("\n")
          )
        }
      }
    }
  } finally {
    // The branch only ever holds the commit it was created from.
    try {
      execFileSync("git", ["branch", "-D", branch], { stdio: "ignore" })
    } catch {
      // It was never created.
    }
    stopServices(factory)
  }

  console.log(
    failed === 0 ? "\nThe environment works." : `\n${failed} check(s) failed.`
  )
  return failed
}
