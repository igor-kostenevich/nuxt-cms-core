import { describe, expect, it } from 'vitest'
import { createReviewPreviews } from '../app/admin/review-previews'

// The previews of a review of changes (020-1): a publication sends only the
// markers of previews the person saw. Never markers read at publish time.

interface Preview { target: string, marker: string | null }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

function setup() {
  const calls: Array<{ targets: string[], answer: ReturnType<typeof deferred<Preview[]>> }> = []
  const review = createReviewPreviews<string, Preview>({
    load: (targets) => {
      const answer = deferred<Preview[]>()
      calls.push({ targets, answer })
      return answer.promise
    },
    key: target => target,
    targetOf: preview => preview.target,
    markerOf: preview => preview.marker,
  })
  return { review, calls }
}

describe('review previews', () => {
  it('a slow preview: nothing can be confirmed until it arrives', async () => {
    const { review, calls } = setup()
    const loading = review.load(['a', 'b'])

    expect(review.status.value).toBe('loading')
    expect(review.confirmed(['a', 'b'])).toBeNull()

    calls[0]!.answer.resolve([{ target: 'a', marker: 'ma' }, { target: 'b', marker: 'mb' }])
    await loading

    expect(review.status.value).toBe('ready')
    expect(review.confirmed(['a', 'b'])).toEqual([{ target: 'a', marker: 'ma' }, { target: 'b', marker: 'mb' }])
  })

  it('a failed preview: nothing can be confirmed; Retry reads it again', async () => {
    const { review, calls } = setup()
    const failing = review.load(['a'])
    calls[0]!.answer.reject(new Error('timeout'))
    await failing

    expect(review.status.value).toBe('error')
    expect(review.error.value).toBeInstanceOf(Error)
    expect(review.confirmed(['a'])).toBeNull()

    const retry = review.load(['a'])
    expect(review.status.value).toBe('loading')
    calls[1]!.answer.resolve([{ target: 'a', marker: 'ma' }])
    await retry

    expect(review.confirmed(['a'])).toEqual([{ target: 'a', marker: 'ma' }])
  })

  it('a document the preview does not cover (the list changed) cannot be confirmed', async () => {
    const { review, calls } = setup()
    const loading = review.load(['a'])
    calls[0]!.answer.resolve([{ target: 'a', marker: 'ma' }])
    await loading

    expect(review.confirmed(['a', 'new'])).toBeNull()
    expect(review.confirmed([])).toBeNull()
  })

  it('an item without a marker (gone) cannot be confirmed', async () => {
    const { review, calls } = setup()
    const loading = review.load(['a'])
    calls[0]!.answer.resolve([{ target: 'a', marker: null }])
    await loading

    expect(review.confirmed(['a'])).toBeNull()
  })

  it('an older answer than the last request is dropped', async () => {
    const { review, calls } = setup()
    const first = review.load(['a'])
    const second = review.load(['a'])

    calls[1]!.answer.resolve([{ target: 'a', marker: 'new' }])
    await second
    calls[0]!.answer.resolve([{ target: 'a', marker: 'old' }])
    await first

    expect(review.confirmed(['a'])).toEqual([{ target: 'a', marker: 'new' }])
  })

  it('a concurrent change: after a publication the previews are spent, a new one is needed', async () => {
    const { review, calls } = setup()
    const loading = review.load(['a'])
    calls[0]!.answer.resolve([{ target: 'a', marker: 'm1' }])
    await loading

    // The server refused the item as changed; the publication is over.
    review.reset()
    expect(review.status.value).toBe('idle')
    expect(review.confirmed(['a'])).toBeNull()

    // A late answer of a request made before the reset does not come back.
    const late = review.load(['a'])
    review.reset()
    calls[1]!.answer.resolve([{ target: 'a', marker: 'm1' }])
    await late
    expect(review.confirmed(['a'])).toBeNull()

    const again = review.load(['a'])
    calls[2]!.answer.resolve([{ target: 'a', marker: 'm2' }])
    await again
    expect(review.confirmed(['a'])).toEqual([{ target: 'a', marker: 'm2' }])
  })

  it('a late publication spends only its own previews, not those of a review opened since', async () => {
    const { review, calls } = setup()
    const first = review.load(['a'])
    calls[0]!.answer.resolve([{ target: 'a', marker: 'm1' }])
    await first

    // A publication starts with these previews...
    const since = review.generation()
    // ...the review is closed and opened again meanwhile.
    review.reset()
    const second = review.load(['a'])
    calls[1]!.answer.resolve([{ target: 'a', marker: 'm2' }])
    await second

    review.spend(since)
    expect(review.confirmed(['a'])).toEqual([{ target: 'a', marker: 'm2' }])

    // Its own publication spends them.
    review.spend(review.generation())
    expect(review.status.value).toBe('idle')
    expect(review.confirmed(['a'])).toBeNull()
  })

  it('two independent reviews (Texts and CSV Review) never share previews or spend each other\'s', async () => {
    const all = setup()
    const item = setup()

    const loadingAll = all.review.load(['a', 'b'])
    all.calls[0]!.answer.resolve([{ target: 'a', marker: 'ma' }, { target: 'b', marker: 'mb' }])
    await loadingAll

    // The open item has its own preview: until it arrives, its question cannot be confirmed.
    const loadingItem = item.review.load(['a'])
    expect(item.review.confirmed(['a'])).toBeNull()
    expect(all.review.confirmed(['a', 'b'])).toEqual([{ target: 'a', marker: 'ma' }, { target: 'b', marker: 'mb' }])

    item.calls[0]!.answer.resolve([{ target: 'a', marker: 'ma2' }])
    await loadingItem
    expect(item.review.confirmed(['a'])).toEqual([{ target: 'a', marker: 'ma2' }])

    // A publication of the open item spends only its preview.
    item.review.spend(item.review.generation())
    expect(item.review.confirmed(['a'])).toBeNull()
    expect(all.review.status.value).toBe('ready')
  })

  it('"Save changes to site" sends only items whose previews it showed: an item without one refuses the whole set', async () => {
    const { review, calls } = setup()
    const loading = review.load(['a', 'b'])
    calls[0]!.answer.resolve([{ target: 'a', marker: 'ma' }])
    await loading

    expect(review.confirmed(['a'])).toEqual([{ target: 'a', marker: 'ma' }])
    expect(review.confirmed(['a', 'b'])).toBeNull()
  })
})
