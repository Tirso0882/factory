// What each agent session cost, read from Claude Code's stream-json output:
// the `result` line that ends a session, and any `rate_limit_event` on the
// way. The run's summary prints it.

import type { AgentStreamEvent } from "@ai-hero/sandcastle"
import { type Role, logFile } from "./factory.mts"

/** One Claude Code session, with what its last `result` line said. */
export interface SessionUsage {
  /** What the session worked on: "#42", "PR #7", or "run" for the planner. */
  readonly subject: string
  readonly role: Role
  readonly id?: string
  /** Absent when the session ended without a result line: unknown. */
  readonly costUsd?: number
  readonly turns?: number
  readonly models?: readonly string[]
  /** The last rate limit event the session saw. */
  readonly rateLimit?: RateLimit
}

/** A `rate_limit_event`'s `rate_limit_info`, as Claude Code sends it. */
export interface RateLimit {
  readonly status: string
  readonly utilization?: number
  readonly resetsAt?: number
}

type StreamFact =
  | { type: "init"; id: string }
  | { type: "result"; costUsd: number; turns: number; models: string[] }
  | { type: "rate-limit"; rateLimit: RateLimit }

const asObject = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined

/** The usage facts in one stream-json line, if it has any. */
const parseLine = (line: string): StreamFact | undefined => {
  if (!line.startsWith("{")) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return undefined
  }
  const obj = asObject(parsed)
  if (obj?.type === "system" && obj.subtype === "init") {
    return typeof obj.session_id === "string"
      ? { type: "init", id: obj.session_id }
      : undefined
  }
  if (
    obj?.type === "result" &&
    typeof obj.total_cost_usd === "number" &&
    typeof obj.num_turns === "number"
  ) {
    return {
      type: "result",
      costUsd: obj.total_cost_usd,
      turns: obj.num_turns,
      models: Object.keys(asObject(obj.modelUsage) ?? {}),
    }
  }
  const info = asObject(obj?.rate_limit_info)
  if (obj?.type === "rate_limit_event" && typeof info?.status === "string") {
    return {
      type: "rate-limit",
      rateLimit: {
        status: info.status,
        ...(typeof info.utilization === "number"
          ? { utilization: info.utilization }
          : {}),
        ...(typeof info.resetsAt === "number"
          ? { resetsAt: info.resetsAt }
          : {}),
      },
    }
  }
  return undefined
}

// Neither unit is documented, so the values go out as Claude Code sent them.
const rateLimitText = ({ status, utilization, resetsAt }: RateLimit) =>
  [
    `rate limit ${status}`,
    ...(utilization === undefined ? [] : [`utilization ${utilization}`]),
    ...(resetsAt === undefined ? [] : [`resets at ${resetsAt}`]),
  ].join(", ")

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`

/** What `sessions` cost together. A session without a result is unknown. */
const amountText = (sessions: readonly SessionUsage[]) => {
  let cost = 0
  let turns = 0
  let unknown = 0
  for (const session of sessions) {
    if (session.costUsd === undefined) unknown++
    else {
      cost += session.costUsd
      turns += session.turns ?? 0
    }
  }
  if (unknown === sessions.length) {
    return `unknown (${plural(unknown, "session")})`
  }
  const known = `$${cost.toFixed(2)}, ${plural(turns, "turn")}`
  return unknown === 0
    ? known
    : `${known}, and ${plural(unknown, "session")} unknown`
}

const groupBy = <K,>(
  sessions: readonly SessionUsage[],
  key: (session: SessionUsage) => K
) => {
  const groups = new Map<K, SessionUsage[]>()
  for (const session of sessions) {
    const k = key(session)
    groups.set(k, [...(groups.get(k) ?? []), session])
  }
  return groups
}

type MutableSession = { -readonly [K in keyof SessionUsage]: SessionUsage[K] }

/** A run's usage, fed each session's raw stream lines. */
export const createUsage = (log: (line: string) => void = console.log) => {
  const all: MutableSession[] = []
  let lastRateLimit: RateLimit | undefined
  return {
    /** The `onAgentStreamEvent` for the sessions of `role` on `subject`. */
    record: (subject: string, role: Role, name: string) => {
      let current: MutableSession | undefined
      const open = () => {
        current = { subject, role }
        all.push(current)
        return current
      }
      return (event: AgentStreamEvent) => {
        if (event.type !== "raw") return
        const line = parseLine(event.line)
        if (line === undefined) return
        if (line.type === "init") {
          // A resumed session's result line counts its earlier calls again,
          // so it replaces what the session had rather than adding to it.
          const resumed = all.find((session) => session.id === line.id)
          if (resumed) {
            delete resumed.costUsd
            delete resumed.turns
            delete resumed.models
            current = resumed
          } else {
            open().id = line.id
          }
          return
        }
        const session = current ?? open()
        if (line.type === "rate-limit") {
          session.rateLimit = line.rateLimit
          lastRateLimit = line.rateLimit
          log(`  ${name}: ${rateLimitText(line.rateLimit)}`)
          return
        }
        session.costUsd = line.costUsd
        session.turns = line.turns
        session.models = line.models
      }
    },
    sessions: (): readonly SessionUsage[] => all,
    /** The run summary's usage lines: none when no session ran. */
    summary: () => {
      if (all.length === 0) return []
      const groups = [
        ...groupBy(all, (session) => session.subject),
        ...groupBy(all, (session) => session.role),
      ]
      return [
        "  Usage, as Claude Code estimates it:",
        ...groups.map(
          ([key, sessions]) => `    ${key}: ${amountText(sessions)}`
        ),
        `    Total: ${amountText(all)}`,
        ...(lastRateLimit === undefined
          ? []
          : [`    Last seen: ${rateLimitText(lastRateLimit)}`]),
      ]
    },
  }
}

/** The usage of this run, which its summary prints. */
export const runUsage = createUsage()

/**
 * The logging for the sessions of `role` on `subject`, named `name`: its log
 * in `logDir` gets every raw stream-json line as it arrives, so a killed
 * session keeps what it had, and the run's usage reads each line.
 */
export const sessionLogging = (
  logDir: string,
  branch: string,
  name: string,
  subject: string,
  role: Role
) => ({
  ...logFile(logDir, branch, name),
  verbose: true,
  onAgentStreamEvent: runUsage.record(subject, role, name),
})
