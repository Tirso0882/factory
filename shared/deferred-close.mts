// Closing sandboxes together, so none loses a worktree it mounted.
//
// Sandcastle works out a bwrap sandbox's mounts once, when it opens, and they
// include the git admin folder of every worktree that exists then. Closing a
// sandbox removes its worktree and that folder, so any sandbox open beside it
// fails its next command (#54). And a sandbox that opens while a finished
// one's worktree is kept mounts that worktree too. So a finished sandbox
// stays until no sandbox is open, and then they all close.

/** What `open` keeps: a sandbox that removes its worktree when disposed. */
type Closable = AsyncDisposable & { readonly worktreePath: string }

/**
 * One set of sandboxes that close together. `open(create)` opens a sandbox
 * with `create` and hands it back with a dispose that only marks it finished:
 * the last one of the set to finish closes them all.
 */
export const deferClose = () => {
  // Sandboxes opening or in use: a sandbox counts from before `create`, so
  // none opens while the finished ones close.
  let inUse = 0
  let finished: Closable[] = []
  let closing: Promise<void> | undefined

  // A sandbox that won't close is logged, not thrown: the task that finished
  // last, which would get the error, isn't the one at fault.
  const closeAll = async () => {
    const boxes = finished
    finished = []
    for (const box of boxes) {
      try {
        await box[Symbol.asyncDispose]()
      } catch (error) {
        console.error(
          `  Couldn't close the sandbox at ${box.worktreePath}:`,
          error
        )
      }
    }
  }

  const release = async () => {
    inUse--
    if (inUse > 0 || finished.length === 0) return
    closing = closeAll()
    try {
      await closing
    } finally {
      closing = undefined
    }
  }

  // Without `close()`: Sandcastle's would remove the worktree at once.
  return async <S extends Closable>(
    create: () => Promise<S>
  ): Promise<Omit<S, "close">> => {
    while (closing) await closing.catch(() => undefined)
    inUse++
    let box: S
    try {
      box = await create()
    } catch (error) {
      await release()
      throw error
    }
    let disposed = false
    const handle = {
      ...box,
      [Symbol.asyncDispose]: async () => {
        if (disposed) return
        disposed = true
        finished.push(box)
        await release()
      },
    }
    Reflect.deleteProperty(handle, "close")
    return handle
  }
}
