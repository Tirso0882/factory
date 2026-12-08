// Keeping a sandbox's variables out of the process list (#44).
//
// Sandcastle's bwrap() turns the env it's given into `--setenv KEY VALUE`
// arguments, and any user on the machine can read a process's arguments
// (`ps -ef`, /proc/<pid>/cmdline). So the wrapped provider gives bwrap no env
// at all: it writes the variables over stdin to a file in the sandbox's
// private home, and every command sources that file first. Only the file's
// path is ever an argument. The values then live in the sandbox processes'
// environment, which only the same user and root can read.
//
// seatbelt() needs none of this: it hands the env to `sandbox-exec` as its
// environment, not as arguments.
//
// The same file keeps the home private (#97). bwrap() makes the home with the
// host's umask, so it can come out group-writable, and tools like swc refuse
// to run from under a home or a `~/.cache` anyone but the owner can write. So
// the home is made 0700 when the file is written, and the file sets umask 077
// for every command that sources it.

import {
  type BindMountSandboxProvider,
  type BindMountSandboxProviderConfig,
  createBindMountSandboxProvider,
} from "@ai-hero/sandcastle"
import { shellQuote } from "./setup.mts"

/** Where the variables are kept, inside the sandbox's private home. */
const ENV_FILE = '"$HOME/.factory-sandbox-env"'

/** What a shell accepts after `export`. A name is written into the env file
 *  unquoted, so anything else could run as a command. */
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Set by bwrap() itself, which let its own values win over the env it was
 *  given; sourcing them from the file would reverse that. */
const SANDBOX_OWNED = new Set(["PATH", "HOME", "TMPDIR"])

/** `env` as a file of `export` lines a POSIX shell can source. It sets
 *  umask 077 first: every command sources it, so each folder a setup step, an
 *  agent or a tool makes in the home is private, as swc wants `~/.cache`. */
const envFileText = (env: Record<string, string>) =>
  "umask 077\n" +
  Object.entries(env)
    .filter(([name]) => !SANDBOX_OWNED.has(name))
    .map(([name, value]) => {
      if (!VARIABLE_NAME.test(name)) {
        throw new Error(
          `Can't pass ${JSON.stringify(name)} into the sandbox: it isn't a valid variable name. Rename it in the .env file or the env that sets it.`
        )
      }
      return `export ${name}=${shellQuote(value)}\n`
    })
    .join("")

type Create = BindMountSandboxProviderConfig["create"]

/** The `create` every bind-mount provider has at runtime, though Sandcastle's
 *  public type leaves it out. */
const createOf = (provider: BindMountSandboxProvider): Create => {
  const { create } = provider as { create?: unknown }
  if (typeof create !== "function") {
    throw new Error(
      `The ${provider.name}() sandbox from Sandcastle has no create(), which factory needs to keep variables out of the process list. Install the Sandcastle version factory's package.json names.`
    )
  }
  return create as Create
}

/**
 * `provider`, delivering the env Sandcastle gives it without passing a value
 * as a process argument. Every exec sources the env file, so the setup steps
 * and the agent see the same variables they would have through `env`, and
 * keep the sandbox's home, made 0700, private.
 */
export const envOutOfArgv = (
  provider: BindMountSandboxProvider
): BindMountSandboxProvider => {
  const create = createOf(provider)
  return createBindMountSandboxProvider({
    name: provider.name,
    env: provider.env,
    sandboxHomedir: provider.sandboxHomedir,
    create: async (options) => {
      const handle = await create({ ...options, env: {} })
      // bwrap() makes the home with the host's umask, so it can come out
      // group-writable, and tools like swc refuse to run from under it. The
      // file's own umask covers only the commands that source it, so this one
      // sets its own, to write the file private.
      const written = await handle.exec(
        `chmod 700 "$HOME" && umask 077 && cat > ${ENV_FILE}`,
        {
          stdin: envFileText(options.env),
        }
      )
      if (written.exitCode !== 0) {
        await handle.close()
        throw new Error(
          `Couldn't write the sandbox's variables into its home: ${written.stderr.trim()} Check that \`factory check\` can start a sandbox.`
        )
      }
      return {
        ...handle,
        // A failed `.` ends a non-interactive shell, so no command runs
        // without its variables.
        exec: async (command, opts) =>
          handle.exec(`. ${ENV_FILE}\n${command}`, opts),
      }
    },
  })
}
