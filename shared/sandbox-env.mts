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

import {
  type BindMountSandboxProvider,
  type BindMountSandboxProviderConfig,
  createBindMountSandboxProvider,
} from "@ai-hero/sandcastle"

/** Where the variables are kept, inside the sandbox's private home. */
const ENV_FILE = '"$HOME/.factory-sandbox-env"'

/** A POSIX shell single-quoted word holding exactly `value`. */
const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** `env` as a file of `export` lines a POSIX shell can source. */
const envFileText = (env: Record<string, string>) =>
  Object.entries(env)
    .map(([name, value]) => {
      if (!NAME.test(name)) {
        throw new Error(
          `Can't pass ${JSON.stringify(name)} to a sandbox: not a variable name`
        )
      }
      return `export ${name}=${quote(value)}\n`
    })
    .join("")

type Create = BindMountSandboxProviderConfig["create"]

/** The `create` every bind-mount provider has at runtime, though Sandcastle's
 *  public type leaves it out. */
const createOf = (provider: BindMountSandboxProvider): Create => {
  const { create } = provider as { create?: unknown }
  if (typeof create !== "function") {
    throw new Error(`The ${provider.name}() sandbox provider has no create()`)
  }
  return create as Create
}

/**
 * `provider`, delivering the env Sandcastle gives it without passing a value
 * as a process argument. Every exec sources the env file, so the setup steps
 * and the agent see the same variables they would have through `env`.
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
      const written = await handle.exec(`umask 077 && cat > ${ENV_FILE}`, {
        stdin: envFileText(options.env),
      })
      if (written.exitCode !== 0) {
        await handle.close()
        throw new Error(
          `Couldn't write the sandbox's env file: ${written.stderr}`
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
