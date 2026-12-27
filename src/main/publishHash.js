// publishHash.js — main-process helper for the contract content hash and the
// publish lifecycle fields (CONTRACT.md, section 8).
//
// contentHash = SHA-256 (lowercase hex) of the canonical JSON of the document:
// keys sorted recursively, UTF-8, no whitespace, and WITHOUT _id, isPublished,
// revision, publishedAt and contentHash.

import { createHash } from 'node:crypto'

export const LIFECYCLE_FIELDS = Object.freeze([
  'isPublished',
  'revision',
  'publishedAt',
  'contentHash'
])

const EXCLUDED_FROM_HASH = new Set(['_id', ...LIFECYCLE_FIELDS])
const DAY_KEYS = new Set([
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday'
])

function compareKeys(left, right) {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function sortValue(value) {
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(sortValue)
  if (value && typeof value === 'object') {
    const sorted = {}
    for (const key of Object.keys(value).sort(compareKeys)) {
      if (value[key] === undefined) continue
      sorted[key] = sortValue(value[key])
    }
    return sorted
  }
  return value
}

/** Canonical JSON: sorted object keys at every level, no whitespace. */
export function canonicalJson(value) {
  return JSON.stringify(sortValue(value))
}

/** Drops the lifecycle fields (and _id) from the top level of a document. */
export function stripLifecycleFields(document) {
  if (!document || typeof document !== 'object' || Array.isArray(document)) return document
  const content = {}
  for (const [key, value] of Object.entries(document)) {
    if (EXCLUDED_FROM_HASH.has(key)) continue
    if (value === undefined) continue
    content[key] = value
  }
  return content
}

/** SHA-256 hex of the canonical content JSON (lifecycle fields ignored). */
export function contentHashOf(document) {
  const content = stripLifecycleFields(document)
  return createHash('sha256').update(canonicalJson(content), 'utf8').digest('hex')
}

/**
 * Adds isPublished / revision / publishedAt / contentHash to a content document
 * (from desktop-shared/publishPayload.js). Never mutates the input.
 */
export function withPublishMetadata(contentDoc, metadata = {}) {
  const content = stripLifecycleFields(contentDoc)
  const contentHash = contentHashOf(content)
  const revisionNumber = Number(metadata.revision)
  const lifecycle = {
    isPublished: metadata.isPublished === undefined ? true : Boolean(metadata.isPublished),
    revision: Number.isInteger(revisionNumber) && revisionNumber >= 1 ? revisionNumber : 1,
    publishedAt:
      metadata.publishedAt instanceof Date
        ? metadata.publishedAt.toISOString()
        : String(metadata.publishedAt ?? new Date().toISOString()),
    contentHash
  }

  const document = {}
  let inserted = false
  for (const [key, value] of Object.entries(content)) {
    if (!inserted && (key === 'subjects' || DAY_KEYS.has(key))) {
      Object.assign(document, lifecycle)
      inserted = true
    }
    document[key] = value
  }
  if (!inserted) Object.assign(document, lifecycle)
  return document
}
