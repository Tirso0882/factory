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

  // The coding standards the reviewer holds each branch to, in .factory/.
  standards: "standards.md",

  // The implementer and reviewer keep their default efforts (medium, high).
  // Subagents run on Opus: the reviewer's /code-review subagents read the
  // diff cold, and that review is what catches the edge cases.
  models: {
    subagent: "claude-opus-5-5",
  },

  // Skills from ~/.claude/skills the agents may use.
  skills: ["pr", "tdd", "code-review"],

  instructions: {
    // The prompt asks for test-first; the tdd skill holds the method. A
    // batch of tests written before any code misses the cases only one
    // test at a time brings up. A commit per slice shows the slicing in
    // the branch's history.
    implement: [
      "Use the tdd skill and build in vertical slices. A slice is one behaviour the issue asks for, end to end: its test, watched failing, then the least code through every layer it needs (host code, prompt, config) to pass it. Commit each slice, then start the next. Never write a batch of tests before the code, or build one layer for every behaviour at once.",
      "No person is here to confirm the seams the skill asks about: choose them yourself, at the public interfaces the issue touches, and name them in your report.",
    ].join("\n\n"),
    // Two fresh subagents, one per axis, before the reviewer's own pass.
    review: [
      "Before your own review, run the code-review skill on the branch. The fixed point is the base branch this prompt diffs against. The spec is the issue above: hand it to the Spec subagent, don't fetch it. There's no person to ask: decide yourself.",
      "Fix every finding that changes what the code does, test first. A note that describes wrong output, or text the code can drop, is a defect: fix it, don't only report it. Report only the judgement calls you chose not to act on, with why.",
      "For code that matches, filters or parses text, test what must not match as well as what must: an input that only uses the same word, or the same word in backticks. A rule the code's own comment allows can still be too broad: hold it to the issue, not to the comment.",
    ].join("\n\n"),
  },
})
