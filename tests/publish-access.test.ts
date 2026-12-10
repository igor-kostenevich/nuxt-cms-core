import { describe, expect, it } from 'vitest'
import { awaitingAdmin, rowAwaitsAdmin } from '../app/admin/publish-access'

// What an editor sees where an owner or admin publishes (020-4).

describe('waiting for an owner or admin', () => {
  it('an editor with unpublished changes waits', () => {
    expect(awaitingAdmin({ canPublish: false, hasUnpublished: true })).toBe(true)
  })

  it('nothing to publish: nothing waits', () => {
    expect(awaitingAdmin({ canPublish: false, hasUnpublished: false })).toBe(false)
  })

  it('unsaved work: the action is Save, not waiting', () => {
    expect(awaitingAdmin({ canPublish: false, hasUnpublished: true, dirty: true })).toBe(false)
  })

  it('who can publish never waits (the publish action is there)', () => {
    expect(awaitingAdmin({ canPublish: true, hasUnpublished: true })).toBe(false)
  })

  it('rows of a list: a draft, newer changes or an entry taken off the site', () => {
    expect(rowAwaitsAdmin(false, 'draft')).toBe(true)
    expect(rowAwaitsAdmin(false, 'changed')).toBe(true)
    expect(rowAwaitsAdmin(false, 'archived')).toBe(true)
    expect(rowAwaitsAdmin(false, 'published')).toBe(false)
    expect(rowAwaitsAdmin(true, 'draft')).toBe(false)
  })
})
