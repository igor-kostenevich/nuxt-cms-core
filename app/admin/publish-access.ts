/**
 * What an editor sees where an owner or admin publishes (020-4). An editor
 * edits everything into drafts but does not publish (`pages.publish`, checked
 * by the server since 020-1); where the publish action would be, the item
 * says that it waits for an owner or admin. Pure: no rights are decided here.
 */

/**
 * The item waits for an owner or admin: the person cannot publish and it has
 * unpublished changes. While something is not saved yet (`dirty`), the action
 * is Save, not waiting.
 */
export function awaitingAdmin(input: { canPublish: boolean, hasUnpublished: boolean, dirty?: boolean }): boolean {
  return !input.canPublish && input.hasUnpublished && !input.dirty
}

/** A row of a list (Content, Pages) that waits: a draft, newer changes, or an entry taken off the site. */
export function rowAwaitsAdmin(canPublish: boolean, status: string): boolean {
  return awaitingAdmin({ canPublish, hasUnpublished: status === 'draft' || status === 'changed' || status === 'archived' })
}
