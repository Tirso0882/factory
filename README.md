<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Tirso0882/factory/main/.github/assets/readme-factory-ondark.svg">
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Tirso0882/factory/main/.github/assets/readme-factory-onlight.svg">
    <img alt="factory" src="https://raw.githubusercontent.com/Tirso0882/factory/main/.github/assets/readme-factory-onlight.svg" height="240" style="margin-bottom: 20px;">
  </picture>
</div>

## What is factory?

A CLI that builds your GitHub issues into pull requests while you're away:

1. You write an issue and label it `ready-for-agent`.
2. You run `factory` in the repo. Each ticket gets its own sandbox and branch, where an agent builds it to your coding standards and a second agent reviews it against them and the issue.
3. You get a pull request with green CI. You review it, and the factory addresses your comments when you hand it back.

Nothing merges by itself, unless a project sets `autoMerge`, and then only a pull request that passes every gate. A ticket the factory can't finish goes to `ready-for-human` with a comment saying why.

It's installed once per machine and works in any repo, Node or not. Each project keeps only a small `.factory/` folder. Agents run in your OS's own sandbox (bwrap on Linux and WSL2, seatbelt on macOS 14+), built on [Sandcastle](https://github.com/mattpocock/sandcastle). A sandbox gets a private home and only the variables you declare, so your repo's `.env` and the credentials in your home never reach an agent. Those variables never appear on a command line, so other users on the machine can't read them from the process list.

## Getting started

You need Node 24+, [`gh`](https://cli.github.com) signed in, a Claude subscription or API key, and Linux, WSL2 or macOS 14+. On Linux, install `bubblewrap`. Docker is needed only if your config declares `services`.

```bash
npm install -g @tirso0882/factory
```

Save your Claude token once per machine in `~/.config/factory/.env`:

```bash
claude setup-token   # prints a token
```

```dotenv
CLAUDE_CODE_OAUTH_TOKEN=...
# or, with an API key: ANTHROPIC_API_KEY=...
```

Then, in each project:

```bash
factory init              # scaffold .factory/
factory check --quick     # check the sandbox, no tokens spent
factory preflight         # one tiny agent call: does the token work?
factory                   # build the ready-for-agent backlog
```

`factory init` picks the toolchain from the repo's lockfile and writes a commented config, a coding standards file and editor types, and gitignores what a run writes. Edit the config, commit `.factory/`, and you're ready. The factory creates the labels it uses the first time it needs them.

## Commands

| Command                    | What it does                                                     |
| -------------------------- | ---------------------------------------------------------------- |
| `factory`                  | Works through the backlog in waves: update, address, plan, build |
| `factory --issue <n>`      | Builds only these issues (repeatable)                            |
| `factory --parallel <n>`   | Caps the agents running at once (default 3)                      |
| `factory --address-pr <n>` | Only addresses your review of one pull request                   |
| `factory --update-pr <n>`  | Only merges the base branch into one pull request                |
| `factory --review <ref>`   | Only runs the reviewer, on a local branch: see below             |
| `factory bench`            | Replays the reviewer on the bench cases: see below               |
| `factory init`             | Scaffolds `.factory/`                                            |
| `factory check [--quick]`  | Checks the sandbox without an agent; `--quick` skips slow checks |
| `factory preflight`        | Checks the Claude token                                          |

Set `FACTORY_DEBUG=1` for full stack traces.

`factory --review <ref> --issue <n>` replays a review: it puts a new local branch, `factory/issue-<n>-replay-<k>`, at `ref`, runs only the reviewer on it against issue `<n>`, and prints its report. Nothing is pushed and nothing on GitHub changes, so you can replay the same `ref` with another prompt and compare the branches. For a past pull request, `ref` is the implementer's last commit (`git fetch origin pull/<n>/head` fetches its commits). `--issue` can go when `ref` is a `factory/issue-<n>` branch. The diff the reviewer reads starts where `ref` meets the base branch, so a squash-merged pull request replays with its own diff.

`factory bench` measures the reviewer on defects you know of. A bench case is a folder, `.factory/bench/<name>/`, with a `case.json`:

```json
{
  "issue": 98,
  "commit": "534419aef6d9cbef674d242097366c1efe5ec8c6",
  "fetch": "pull/100/head",
  "probes": [
    {
      "name": "a section with no bullet is kept",
      "command": "node --test .factory/bench/issue-98/no-bullet.probe.test.mts"
    }
  ]
}
```

`commit` is the implementer's last commit before review, and `fetch` what `git fetch origin` needs to get it when the clone lacks it. Each probe is a command that exits 0 once its defect is fixed, and the files it needs go in the case's folder. Name a probe's test file so the project's test command doesn't pick it up, as `*.probe.test.mts` here: otherwise the checks fail on the defect too. For each case, or only `--case <name>`, the bench replays the review on `commit` as `--review` does, copies the case's folder into the replay's worktree, uncommitted, and runs the probes and the checks there. It prints a table, a row per case and a total, of the probes caught (passed), whether the checks pass, and the reviewer's cost, tokens and turns, and writes the same to `.factory/logs/bench-<time>.json` to compare two runs. A case whose `case.json` is invalid, or whose commit can't be fetched, fails alone. Nothing is pushed and nothing on GitHub changes. Each case costs a review session.

## How a run works

Each wave does four things:

- **Update:** merges the base branch into every factory pull request that conflicts with it, with an agent resolving the conflicts.
- **Address:** takes each factory pull request you labelled `ready-for-agent` back to an agent with your unresolved review comments. The factory scans what the agent commits for a check it weakens, as it does a CI fix.
- **Plan:** lists the open `ready-for-agent` issues you wrote, drops the blocked ones and those another run is on, and picks which can be built side by side. It sends back a ticket that needs a decision it doesn't make, such as a dependency upgrade, or whose acceptance criterion only a person watching a real run could check when a test could check it: the factory comments its reason on the issue and swaps `ready-for-agent` for `needs-info` (`names.needsInfoLabel`). A criterion that only needs Docker, a browser or a service the sandbox lacks doesn't send a ticket back. With one ticket, or tickets you name with `--issue`, no planner runs, so none is sent back. Before the planner, the factory runs the setup steps and the checks on the base branch in a sandbox, once per base commit: a check that fails there stops the run, naming it, before any agent starts.
- **Build:** for each ticket, an implementer builds it on `factory/issue-<n>`, a reviewer checks it (first through two fresh subagents on `models.subagent`, one against the issue and one against the coding standards, whose findings it fixes, then on its own; it fixes every defect it finds, test first, and the pull request lists each finding it leaves unfixed on purpose, with why, under "For a person to look at"), the factory runs the checks after each of them and scans the branch for a check it weakens (a skipped or focused test, a deleted test file, or a lint or type suppression with no comment saying why), a writer drafts the pull request, and the factory waits for CI, handing failures back to the implementer and scanning each fix the same way. A weakened check the fix attempts leave doesn't stop the pull request: it lists it under "For a person to look at", in one section with the writer's own notes, and keeps that list up to date as later fixes change the branch. Once CI passes, the factory notes under "Not verified" which commit it passed on and which checks ran, linking their runs, and ticks the items that name a check CI ran in code, as `e2e`; an item that needs a person stays unticked, and a person's edits to the body stay. Nor does a large branch: past `limits.largeDiffLines` changed lines (700 by default, lockfiles left out), the pull request opens by saying how large it is and that it may be worth splitting, and the run's summary names the ticket.

A ticket or pull request carries the `factory:in-progress` label while a run works on it, and loses it whatever the outcome. A label added more than `timeouts.ticketMs` ago is stale, so a run that was killed doesn't block its ticket.

No agent can fetch a web page, search the web or edit a notebook, and the planner can't use the Edit or Write tools: Claude Code denies them, whatever the config or the repo's `.claude/settings.json` says.

Only issues and reviews from the repo's owner are acted on. The pull requests the factory opens carry the `factory` label.

Worktrees branch from `origin/main`, so you can start a run from any branch, even with uncommitted work. If you push to a factory branch during a run, your commit is kept and the ticket waits for the next run. A ticket gets 3 hours (`timeouts.ticketMs`) before it goes to `ready-for-human`. Agent logs are in `.factory/logs/`, each with its session's raw `stream-json` lines as they arrive. When a ticket's run is aborted, times out or fails, the transcript of each session it killed is copied there too, with its subagents', as `<branch>-<role>-<session id>.jsonl`, before its sandbox closes. The summary ends with what the sessions cost and how many turns they took, as Claude Code estimates it: per ticket or pull request, for the run's own planner and preflight, per role and in total, with the last rate limit an agent reported. A session killed before its result counts as unknown. Each rate limit an agent reports is also logged as it arrives. Ctrl-C stops the agents and the setup steps, then cleans up; a second Ctrl-C quits at once, as it does in `factory check`. A ticket that stops keeps what its agent hadn't committed, untracked files too, as a `wip(factory)` commit on its branch; if the run quits before it can, the next run makes that commit. An agent that can't log in, or one that hits the subscription's usage limit, stops the run the same way: what's in flight and what hasn't started keep `ready-for-agent`, and the summary says when the limit resets.

## Writing a ticket

The agents read the issue's body, your comments on it and its parent issue's body, so put the context there. To hold a ticket until another is done, mark it as blocked by that issue (the issue's Relationships, in its sidebar). The planner picks it up once the blocker is closed.

## Configuration

`.factory/factory.config.mts` declares what's specific to the project. Everything else has a default.

```ts
import { defineFactory, pnpm } from "factory"

export default defineFactory({
  version: "^0.1.5", // the CLI versions this config works with; init sets it
  toolchains: [pnpm()], // or npm(), uv(): caches, locked installs, health checks
  checks: [
    { name: "lint", command: "pnpm lint" },
    { name: "test", command: "pnpm test", slow: true },
  ],
  standards: "standards.md", // what the agents write to and the reviewer checks
  skills: ["pr"], // from ~/.claude/skills
})
```

| Setting                                            | For                                                                                                                  |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `checks`                                           | Quality gates the host runs on the base branch, after the implementer and the reviewer, and `factory check` runs too |
| `probes`                                           | Environment health, such as dependencies installed or the database answering                                         |
| `toolchains`, `mounts`, `setup`                    | What the sandbox needs                                                                                               |
| `services`, `env`, `maxSlots`                      | A Docker Compose file of test services, and variables per parallel slot                                              |
| `standards`, `skills`, `instructions`              | Guidance for the agents                                                                                              |
| `names`, `models`, `limits`, `timeouts`, `retries` | Labels, branch names, models and limits, to override defaults                                                        |
| `autoMerge`                                        | GitHub's auto-merge for a pull request that passes every gate, off by default                                        |

Project knowledge, such as where tests live and the commit scopes, belongs in the project's `AGENTS.md` or `CLAUDE.md`, which every agent reads. The factory's own [config](./.factory/factory.config.mts) is a working example.

Agents run on Opus 5.5, with Sonnet 5.5 planning and running every agent's subagents, and Haiku 5.5 for preflight; `models` changes any of them, and `models.subagent` the subagents' model. The reviewer writes the pull request in its own session, quoting the checks the host ran as its evidence, so `models.prWriter` and the `prWriter` caps in `limits` do nothing; `instructions.publish` still reaches the reviewer when it writes the pull request.

A session has no cap on its turns or spend unless `limits` sets one per role, such as `limits: { maxTurns: { implementer: 200 }, maxBudgetUsd: { implementer: 10 } }`. Each cap is per session, not per ticket: a ticket runs many sessions, each with the whole cap. Spend is Claude Code's estimate, and can pass `maxBudgetUsd` by one response. A session that stops at a cap hands its ticket or pull request to a person, saying which cap and its value.

A run starts tickets until the subscription's limit stops it, unless `limits.stopAtLimitUsage` sets a fraction of the limit, from 0 to 1, such as `0.9`. Once the usage Claude Code last reported passes it, for whichever window (five hours or seven days) is nearest its limit, no ticket or pull request starts, and those in flight finish. The summary lists what was left untouched, still labelled for a later run, and when the limit resets. Usage is only known once a session reports it, so a run that starts past the setting still starts its first tickets.

Every pull request waits for a person to merge it, unless `autoMerge` names how GitHub merges one: `"squash"`, `"merge"` or `"rebase"`. Then, once CI passes on a ticket's pull request, the factory turns on GitHub's auto-merge with that method (`gh pr merge --auto`) only if every gate holds: the reviewer found every acceptance criterion met, none missing or not verifiable; every item under "Not verified" names a check CI passed, whatever its box says; no weakened check survived; the reviewer left no finding unfixed; and the diff isn't large (`limits.largeDiffLines`). The repo's branch protection stays the last gate: GitHub merges once its required checks and rules pass. Its body ends with a line saying every gate passed. A pull request that fails a gate waits for a person, and the run's summary names the first gate that held it, such as `#42: left for you: 1 criterion not verifiable`. A pull request the factory updated or sent back through a review never auto-merges. CI passing isn't enough evidence on its own, so turn it on only once `factory bench` shows the reviewer catches your known defects. The repo must allow auto-merge (Settings, General, "Allow auto-merge"): `factory check` fails when it doesn't.

An agent keeps 12,000 characters of a command's output, not Claude Code's 30,000, since every later turn carries them. Setting `BASH_MAX_OUTPUT_LENGTH` in either `.env` file, or in `env` for every slot, changes it.

A project's `.factory/.env` overrides `~/.config/factory/.env`.

In VS Code, keep the editor from watching what a run writes, or each worktree's `node_modules` uses up the system's file watches. In `.vscode/settings.json`:

```jsonc
"files.watcherExclude": {
  "**/.sandcastle/**": true,
  "**/.factory/logs/**": true,
  "**/.factory/node_modules/**": true
}
```

## Development

```bash
npm install
npm run typecheck   # Type-check
npm test            # Run tests with node --test
npm run lint        # Lint with ESLint
npm run format      # Format with Prettier (format:check only checks)
npm run api:check   # Check api/factory.api.md, the public config API
npm run api:report  # Rewrite it after changing what index.mts exports
```

The factory builds its own tickets: file an issue here, label it `ready-for-agent`, and run `factory`. CI also runs `factory check --quick` in the real sandbox: on bwrap for every change, and on seatbelt each week or when run by hand. Releases are cut by release-please and published to npm by CI.
