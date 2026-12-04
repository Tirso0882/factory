// Waiting on what a sandbox runs, so a stopped run stops waiting at once.

/** `running`, or the signal's reason once it aborts. `exec()` takes no
 *  signal: what it started ends when the sandbox closes. */
export const until = <T,>(running: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) return abort()
    signal.addEventListener("abort", abort, { once: true })
    running.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", abort)
    })
  })
