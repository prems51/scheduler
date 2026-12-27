/**
 * Shared PublishStore helpers.
 *
 * The store interface is:
 *   getMeta(kind, scheduleKey) -> null | { scheduleKey, revision, contentHash, isPublished, publishedAt }
 *   upsert(kind, document, { expectedRevision }) -> { ok: true } | { ok: false, conflict: true }
 *   setPublished(kind, scheduleKey, patch, { expectedRevision }) -> { ok: true } | { ok: false, conflict: true }
 *   listKeys(kind) -> meta[]
 *   close() -> void
 *
 * `expectedRevision` is null for a first insert; otherwise it must equal the
 * revision currently stored. A mismatch returns conflict and never overwrites.
 * The Scheduler never creates collections or indexes (see CONTRACT.md §10).
 */

export const PUBLISH_KINDS = Object.freeze(['section', 'teacher'])

export const COLLECTION_BY_KIND = Object.freeze({
  section: 'schedules',
  teacher: 'teacherSchedules'
})

export function requireKind(kind) {
  if (!PUBLISH_KINDS.includes(kind)) {
    throw new Error(`Unknown publish kind "${kind}".`)
  }
  return kind
}

export function collectionNameForKind(kind) {
  return COLLECTION_BY_KIND[requireKind(kind)]
}

function isoValue(value) {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

export function normalizeMeta(document) {
  if (!document) return null
  return {
    scheduleKey: document.scheduleKey,
    revision: Number(document.revision ?? 0),
    contentHash: document.contentHash ?? null,
    isPublished: Boolean(document.isPublished),
    publishedAt: isoValue(document.publishedAt)
  }
}

/** Convert a payload document to the MongoDB representation (BSON Date). */
export function toMongoDocument(document) {
  const copy = { ...document }
  delete copy._id
  if (copy.publishedAt !== null && copy.publishedAt !== undefined) {
    const date = copy.publishedAt instanceof Date ? copy.publishedAt : new Date(copy.publishedAt)
    if (Number.isNaN(date.getTime())) throw new Error('publishedAt is not a valid date.')
    copy.publishedAt = date
  }
  return copy
}

/** Remove anything that looks like a MongoDB connection string from an error. */
export function sanitizeStoreError(error) {
  const raw =
    error && typeof error === 'object' && 'message' in error
      ? String(error.message)
      : String(error ?? 'Unknown error')
  return raw.replace(/mongodb(?:\+srv)?:\/\/[^\s'"]+/gi, 'mongodb://[redacted]')
}

export function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}
