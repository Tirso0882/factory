// The factory's settings for its own repo: the factory builds the factory's
// ready-for-agent issues into pull requests.
//
//   factory check --quick   check the sandbox after changing this file

import { defineFactory, npm } from "factory"

export default defineFactory({
  // The factory CLI versions this config works with. A CLI outside the range
  // stops and names the version to install. 0.1.2 is the first with npm().
  version: "^0.1.2",

  // npm, because the release publishes with npm's trusted publishing.
  toolchains: [npm()],

  // The same gates as CI (.github/workflows/ci.yml).
  checks: [
    { name: "typecheck", command: "npm run typecheck" },
    { name: "test", command: "npm test" },
    { name: "lint", command: "npm run lint" },
    { name: "format", command: "npm run format:check" },
    { name: "api", command: "npm run api:check" },
  ],

  // npm() skips install scripts. esbuild has one, but tsx runs without it
  // because esbuild's binary comes as an optional dependency: the CLI
  // starting proves it.
  probes: [
    {
      name: "the CLI runs without esbuild's install script",
      command: "node bin/factory.mjs --version",
    },
  ],

  // The coding standards the agents write to and the reviewer holds each
  // branch to, in .factory/.
  standards: "standards.md",

  // The reviewer at xhigh effort: on the issue-98 bench case it caught both
  // defects in each of 2 runs, for about $1.30 a review; at high it caught 1
  // of 2 in each of 5, for about $0.65.
  models: { reviewer: { effort: "xhigh" } },

  // Skills from ~/.claude/skills the agents may use.
  skills: ["pr"],

  // No autoMerge: every pull request waits for a person until the bench
  // shows the reviewer catches the known defects, and a person decides.
})
