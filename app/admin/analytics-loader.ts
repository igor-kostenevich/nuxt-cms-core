/**
 * Loads the Analytics overview for a selection (013): only the answer to the
 * latest request is kept, so a slow answer for an earlier period never
 * replaces a newer one; asking again for the same selection while it loads
 * makes no second request.
 */
export function createLatestLoader<S, T>(fetch: (selection: S) => Promise<T>, apply: {
  start: () => void
  done: (value: T) => void
  fail: (error: unknown) => void
}) {
  let latest = 0
  let loadingKey: string | null = null

  async function load(selection: S) {
    const key = JSON.stringify(selection)

    if (key === loadingKey) {
      return
    }

    const request = ++latest
    loadingKey = key
    apply.start()

    try {
      const value = await fetch(selection)

      if (request === latest) {
        apply.done(value)
      }
    }
    catch (error) {
      if (request === latest) {
        apply.fail(error)
      }
    }
    finally {
      if (request === latest) {
        loadingKey = null
      }
    }
  }

  return { load }
}
