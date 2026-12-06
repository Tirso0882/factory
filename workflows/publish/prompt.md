# TASK

Your review is done. Now write the pull request for branch `{{BRANCH}}`, which builds issue #{{ISSUE_NUMBER}}: {{ISSUE_TITLE}}. The host pushes the branch and opens the pull request with what you write. Its reader is the maintainer, who reviews and merges it.

You already hold the issue, the diff and your report. Don't change the code, commit, push, or run `gh`.

# THE CHANGE

After your review, the host ran the checks, and the implementer may have committed fixes for them. The branch as it ships:

## Commits

!`git log --format="%h %s%n%b" {{BASE_REF}}..HEAD`

## Files

!`git diff --stat {{BASE_REF}}...HEAD`

Read what changed since your review with `git diff`, from the last commit you reviewed.

# EVIDENCE

Evidence comes from runs, not from claims. The host ran the project's checks on the branch as it ships. Here is each check's exit code and the end of its output:

<check-results>

{{CHECK_RESULTS}}

</check-results>

Quote these results for the "after", trimmed to the lines that matter. Don't run the tests again. For the "before", name the tests that fail without the change, as pseudocode if that's clearer. Never invent output.

# THE BODY

{{PULL_REQUEST_GUIDE}}

Then add two sections at the end:

```markdown
## Not verified

- [ ] <each acceptance criterion the sandbox couldn't check, as the issue words it, with what a person should do to check it>

Closes #{{ISSUE_NUMBER}}
```

- Take the **Not verified** list from the `Not verified:` lines in the commit bodies and from your report. Leave the section out only if every criterion was verified.
- When a check CI runs covers an item, name the check in code, as it is called in the CI workflow, followed by "check", "job" or "suite", such as "the `e2e` job": once CI passes, the factory ticks the item. It ticks nothing else.
- A check that passed in `<check-results>` is verified, whatever your report or a commit says: the host's run wins. Don't list it under **Not verified**. When they disagree, for example your own run of the check failed in the sandbox, say so in one line beside the host's result where you quote it for the "after", not under **Not verified**: the host drops any item there that names a check that passed.
- Don't list the findings your report left unfixed: the host adds them under "For a person to look at" itself.
- Use the repo's domain language: the glossary `AGENTS.md` or `CLAUDE.md` points to, if there is one.
- Keep it short. The maintainer reads the diff too.

# THE TITLE

One line in Conventional Commits: `type(scope): subject`. Same types and scopes as the commits above, plain words, lowercase, no full stop, no issue number (GitHub adds the pull request's).

# OUTPUT

Don't write the pull request to a file. When you have the title and the body, output <promise>COMPLETE</promise>. The host then asks you for them, and opens the pull request with them.

{{INSTRUCTIONS}}
