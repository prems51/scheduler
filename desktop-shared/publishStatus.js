/**
 * Pure publish status derivation. No Electron, no Node, no database access.
 *
 * Publication row fields used:
 *   status        'draft' | 'pending' | 'published' | 'failed'
 *   content_hash  hash of the content last accepted by the server
 *   revision      increments on every server document change
 *   last_error    last failed attempt message
 *
 * Local status meanings (always per environment):
 *   published      local row status is 'published' and draft hash matches
 *   changes_pending published on the server, draft hash differs
 *   unpublished    a server document exists but isPublished = false, or a
 *                  publication was withdrawn locally
 *   not_published  never published on the server
 *   removed_from_draft published on server but no longer exists in the draft
 *   failed         overlay flag: the last attempt failed
 *   blocked        overlay flag: the validator has errors for this schedule
 */

export const PUBLISH_STATUSES = Object.freeze({
  NOT_PUBLISHED: 'not_published',
  PUBLISHED: 'published',
  CHANGES_PENDING: 'changes_pending',
  UNPUBLISHED: 'unpublished',
  REMOVED_FROM_DRAFT: 'removed_from_draft'
})

export const PUBLISH_STATUS_VALUES = Object.freeze([
  PUBLISH_STATUSES.NOT_PUBLISHED,
  PUBLISH_STATUSES.PUBLISHED,
  PUBLISH_STATUSES.CHANGES_PENDING,
  PUBLISH_STATUSES.UNPUBLISHED,
  PUBLISH_STATUSES.REMOVED_FROM_DRAFT
])

function normalizedHash(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

/**
 * Derive one schedule's status and overlays.
 *
 * @param {object} input
 * @param {boolean} input.draftExists true when the section/teacher still exists in the draft
 * @param {string|null} input.draftHash hash of the current draft content, or null
 * @param {object|null} input.publication local publications row, or null
 * @param {boolean} [input.blocked] validation errors affect this schedule
 * @returns {{status: string, failed: boolean, blocked: boolean}}
 */
export function deriveScheduleStatus({ draftExists, draftHash, publication, blocked = false }) {
  const pub = publication || null
  const publishedOnServer = Boolean(pub && pub.status === 'published' && normalizedHash(pub.content_hash))
  const everPublished = Boolean(
    pub &&
      normalizedHash(pub.content_hash) &&
      (publishedOnServer || Number(pub.revision || 0) > 0)
  )
  const failed = Boolean(
    pub && (pub.status === 'failed' || (pub.last_error !== null && pub.last_error !== '' && pub.last_error !== undefined))
  )
  const isBlocked = Boolean(blocked)

  if (!draftExists) {
    if (publishedOnServer) {
      return { status: PUBLISH_STATUSES.REMOVED_FROM_DRAFT, failed, blocked: isBlocked }
    }
    if (everPublished) {
      return { status: PUBLISH_STATUSES.UNPUBLISHED, failed, blocked: isBlocked }
    }
    return { status: PUBLISH_STATUSES.NOT_PUBLISHED, failed, blocked: isBlocked }
  }

  if (publishedOnServer) {
    const draft = normalizedHash(draftHash)
    const publishedHash = normalizedHash(pub.content_hash)
    if (draft && draft === publishedHash) {
      return { status: PUBLISH_STATUSES.PUBLISHED, failed, blocked: isBlocked }
    }
    return { status: PUBLISH_STATUSES.CHANGES_PENDING, failed, blocked: isBlocked }
  }

  if (everPublished) {
    return { status: PUBLISH_STATUSES.UNPUBLISHED, failed, blocked: isBlocked }
  }

  return { status: PUBLISH_STATUSES.NOT_PUBLISHED, failed, blocked: isBlocked }
}
