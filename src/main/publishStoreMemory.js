import { cloneJson, normalizeMeta, requireKind } from './publishStore.js'

/**
 * In-memory PublishStore fake for tests and dry runs. Mirrors the Mongo
 * implementation: whole-document replace, CAS by expected revision, no stale
 * fields, and the same meta projection shape.
 */
export function createMemoryPublishStore(seed = {}) {
  const collections = {
    section: new Map(),
    teacher: new Map()
  }
  for (const kind of ['section', 'teacher']) {
    for (const document of seed[kind] ?? []) {
      collections[kind].set(document.scheduleKey, cloneJson(document))
    }
  }

  function assertDocument(kind, document) {
    requireKind(kind)
    if (!document || typeof document !== 'object') throw new Error('A document is required.')
    if (typeof document.scheduleKey !== 'string' || !document.scheduleKey) {
      throw new Error('A document scheduleKey is required.')
    }
  }

  return {
    async getMeta(kind, scheduleKey) {
      requireKind(kind)
      const document = collections[kind].get(scheduleKey)
      return normalizeMeta(document)
    },

    async getDocument(kind, scheduleKey) {
      requireKind(kind)
      const document = collections[kind].get(scheduleKey)
      return document ? cloneJson(document) : null
    },

    async documents(kind) {
      requireKind(kind)
      return [...collections[kind].values()].map(cloneJson)
    },

    async upsert(kind, document, { expectedRevision = null } = {}) {
      assertDocument(kind, document)
      const map = collections[kind]
      const existing = map.get(document.scheduleKey)
      if (expectedRevision === null || expectedRevision === undefined) {
        if (existing) return { ok: false, conflict: true }
      } else {
        if (!existing) return { ok: false, conflict: true }
        if (Number(existing.revision) !== Number(expectedRevision)) {
          return { ok: false, conflict: true }
        }
      }
      map.set(document.scheduleKey, cloneJson(document))
      return { ok: true }
    },

    async setPublished(
      kind,
      scheduleKey,
      patch,
      { expectedRevision = null } = {}
    ) {
      requireKind(kind)
      const map = collections[kind]
      const existing = map.get(scheduleKey)
      if (!existing) return { ok: false, conflict: true }
      if (
        expectedRevision === null ||
        expectedRevision === undefined ||
        Number(existing.revision) !== Number(expectedRevision)
      ) {
        return { ok: false, conflict: true }
      }
      const next = {
        ...existing,
        isPublished: Boolean(patch.isPublished),
        revision: Number(patch.revision),
        publishedAt: patch.publishedAt ?? null
      }
      map.set(scheduleKey, cloneJson(next))
      return { ok: true }
    },

    async listKeys(kind) {
      requireKind(kind)
      return [...collections[kind].values()]
        .map(normalizeMeta)
        .sort((a, b) => a.scheduleKey.localeCompare(b.scheduleKey))
    },

    async close() {}
  }
}
