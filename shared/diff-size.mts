// How large a ticket's branch is, from `git diff --numstat` against the base,
// so a pull request past `limits.largeDiffLines` says so. A large pull
// request is expensive to build and hard to review; the flag never blocks it.

/** A branch's changed lines, added plus deleted, and its changed files. */
export type DiffSize = { lines: number; files: number }

/**
 * The size of the diff `numstat` describes, if it has more changed lines than
 * `limit`. A binary file counts as a changed file with no lines.
 */
export const largeDiff = (
  numstat: string,
  limit: number
): DiffSize | undefined => {
  const rows = numstat.split("\n").filter((row) => row.trim() !== "")
  const lines = rows
    .flatMap((row) => row.split("\t").slice(0, 2))
    .reduce((sum, count) => sum + (Number(count) || 0), 0)
  return lines > limit ? { lines, files: rows.length } : undefined
}

/** A diff's size, as a person reads it. */
export const diffSizeText = ({ lines, files }: DiffSize) =>
  `${lines} changed lines in ${files} ${files === 1 ? "file" : "files"}, lockfiles left out`
