import type { CmsItemPreview, CmsItemPublishResult } from '../../app/data/repositories/items.repository'

/** A preview of an item with a draft in its original and nothing missing (020): override what a test needs. */
export function itemPreview(overrides: Partial<CmsItemPreview> = {}): CmsItemPreview {
  return {
    target: { page: 'home' },
    kind: 'page',
    marker: 'marker-1',
    live: true,
    archived: false,
    openInEditor: true,
    openBy: null,
    locales: [{ locale: 'uk', active: true, isDefault: true, draftUpdatedAt: '2026-11-15T11:00:00Z', draftBy: null, publishedAt: null, otherChanges: false }],
    gaps: [],
    missing: [],
    blocked: null,
    ...overrides,
  }
}

/** A publication that went through. */
export function itemPublished(overrides: Partial<CmsItemPublishResult> = {}): CmsItemPublishResult {
  return {
    target: { page: 'home' },
    status: 'published',
    reason: null,
    publishedAt: '2026-11-15T12:00:00Z',
    locales: ['uk'],
    gaps: [],
    ...overrides,
  }
}
