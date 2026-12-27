import { afterEach, describe, expect, it } from 'vitest'
import { buildSectionDoc } from '../desktop-shared/publishPayload.js'
import { buildPublishSnapshot } from '../src/main/identityApi.js'
import { contentHashOf, withPublishMetadata } from '../src/main/publishHash.js'
import {
  publishAll,
  publishSection,
  publishTeacher,
  republishAll,
  republishSchedule,
  unpublishAll,
  unpublishSchedule
} from '../src/main/publishService.js'
import { getTimetablePublishStatuses } from '../src/main/publishStatusApi.js'
import { createMemoryPublishStore } from '../src/main/publishStoreMemory.js'
import { createPublishDb } from './helpers/publish-db.js'

const NOW1 = '2026-12-25T10:30:00.000Z'
const NOW2 = '2026-12-25T11:00:00.000Z'
const NOW3 = '2026-12-25T11:30:00.000Z'
const NOW4 = '2026-12-25T12:00:00.000Z'

function statusByKey(statuses, key) {
  return statuses.statuses.find((entry) => entry.schedule_key === key)
}

describe('publishService with the fake store', () => {
  const cleanups = []
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup()
  })

  it('publishes, skips identical content, and bumps revision by exactly 1 per change', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()

    const first = await publishSection(db, store, 1, 10, { environment: 'test', now: NOW1 })
    expect(first).toMatchObject({
      kind: 'section',
      action: 'publish',
      result: 'published',
      revision: 1,
      error: null
    })
    expect(first.content_hash).toBe(
      contentHashOf(buildSectionDoc(buildPublishSnapshot(db, 1), 10))
    )
    const serverDoc = await store.getDocument('section', first.schedule_key)
    expect(serverDoc).toMatchObject({
      isPublished: true,
      revision: 1,
      publishedAt: NOW1,
      contentHash: first.content_hash
    })
    expect(
      db
        .prepare("SELECT * FROM publications WHERE environment = 'test' AND schedule_key = ?")
        .get(first.schedule_key)
    ).toMatchObject({
      status: 'published',
      revision: 1,
      content_hash: first.content_hash,
      published_at: NOW1,
      last_error: null
    })

    const skipped = await publishSection(db, store, 1, 10, { environment: 'test', now: NOW2 })
    expect(skipped).toMatchObject({
      result: 'skipped',
      revision: 1,
      content_hash: first.content_hash,
      error: null
    })
    expect((await store.getDocument('section', first.schedule_key)).revision).toBe(1)

    db.prepare('UPDATE slots SET venue_id = 5 WHERE id = 100').run()
    const changed = await publishSection(db, store, 1, 10, {
      environment: 'test',
      now: NOW3
    })
    expect(changed.result).toBe('published')
    expect(changed.revision).toBe(2)
    expect(changed.content_hash).not.toBe(first.content_hash)
    expect(changed.content_hash).toBe(
      contentHashOf(buildSectionDoc(buildPublishSnapshot(db, 1), 10))
    )
    const updatedDoc = await store.getDocument('section', first.schedule_key)
    expect(updatedDoc).toMatchObject({
      revision: 2,
      publishedAt: NOW3,
      contentHash: changed.content_hash
    })

    const logs = db
      .prepare("SELECT * FROM publish_log WHERE schedule_key = ? ORDER BY id")
      .all(first.schedule_key)
    expect(logs.map((entry) => entry.result)).toEqual(['published', 'skipped', 'published'])
  })

  it('replaces the whole server document so stale fields cannot remain', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const snapshot = buildPublishSnapshot(db, 1)
    const content = buildSectionDoc(snapshot, 10)
    const key = content.scheduleKey
    const store = createMemoryPublishStore({
      section: [
        {
          ...content,
          isPublished: true,
          revision: 1,
          publishedAt: NOW1,
          contentHash: 'old-hash',
          staleField: 'must disappear'
        }
      ]
    })

    const result = await publishSection(db, store, 1, 10, { environment: 'test', now: NOW2 })
    expect(result.result).toBe('published')
    expect(result.revision).toBe(2)
    const stored = await store.getDocument('section', key)
    expect(stored).not.toHaveProperty('staleField')
    expect(stored.revision).toBe(2)
    expect(stored.contentHash).toBe(result.content_hash)
  })

  it('returns to published when an edit is undone', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    const published = await publishSection(db, store, 1, 10, {
      environment: 'test',
      now: NOW1
    })

    expect(statusByKey(getTimetablePublishStatuses(db, 1, 'test'), published.schedule_key).status).toBe(
      'published'
    )

    db.prepare('UPDATE slots SET venue_id = 5 WHERE id = 100').run()
    expect(
      statusByKey(getTimetablePublishStatuses(db, 1, 'test'), published.schedule_key).status
    ).toBe('changes_pending')

    db.prepare('UPDATE slots SET venue_id = 1 WHERE id = 100').run()
    expect(
      statusByKey(getTimetablePublishStatuses(db, 1, 'test'), published.schedule_key).status
    ).toBe('published')
  })

  it('marks affected teachers changes_pending when their section slot changes', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    const sectionPub = await publishSection(db, store, 1, 10, {
      environment: 'test',
      now: NOW1
    })
    const teacherKn = await publishTeacher(db, store, 1, 1, {
      environment: 'test',
      now: NOW1
    })
    const teacherPag = await publishTeacher(db, store, 1, 2, {
      environment: 'test',
      now: NOW1
    })
    expect(teacherKn.result).toBe('published')
    expect(teacherPag.result).toBe('published')

    // Slot 100 belongs to section 5-B and teacher KN only.
    db.prepare('UPDATE slots SET venue_id = 5 WHERE id = 100').run()
    const statuses = getTimetablePublishStatuses(db, 1, 'test')
    expect(statusByKey(statuses, sectionPub.schedule_key).status).toBe('changes_pending')
    expect(statusByKey(statuses, teacherKn.schedule_key).status).toBe('changes_pending')
    expect(statusByKey(statuses, teacherPag.schedule_key).status).toBe('published')
  })

  it('unpublishes and republishes with revision +1 and idempotent skips', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    const published = await publishSection(db, store, 1, 10, {
      environment: 'test',
      now: NOW1
    })
    const key = published.schedule_key

    const unpublished = await unpublishSchedule(db, store, {
      timetableId: 1,
      kind: 'section',
      scheduleKey: key,
      environment: 'test',
      now: NOW2
    })
    expect(unpublished).toMatchObject({ result: 'unpublished', revision: 2 })
    expect(await store.getMeta('section', key)).toMatchObject({
      revision: 2,
      isPublished: false,
      publishedAt: NOW2
    })
    expect(
      db.prepare("SELECT * FROM publications WHERE environment = 'test' AND schedule_key = ?").get(key)
    ).toMatchObject({ status: 'draft', revision: 2 })
    expect(statusByKey(getTimetablePublishStatuses(db, 1, 'test'), key).status).toBe('unpublished')

    const skipped = await unpublishSchedule(db, store, {
      timetableId: 1,
      kind: 'section',
      scheduleKey: key,
      environment: 'test',
      now: NOW3
    })
    expect(skipped).toMatchObject({ result: 'skipped', revision: 2 })

    const republished = await republishSchedule(db, store, {
      timetableId: 1,
      kind: 'section',
      scheduleKey: key,
      environment: 'test',
      now: NOW4
    })
    expect(republished).toMatchObject({
      action: 'republish',
      result: 'republished',
      revision: 3,
      content_hash: published.content_hash
    })
    expect(await store.getMeta('section', key)).toMatchObject({
      revision: 3,
      isPublished: true,
      publishedAt: NOW4
    })
    expect(statusByKey(getTimetablePublishStatuses(db, 1, 'test'), key).status).toBe('published')
  })

  it('blocks validation errors, and requires one explicit confirmation for warnings', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    const key = buildSectionDoc(buildPublishSnapshot(db, 1), 10).scheduleKey

    db.prepare('UPDATE slots SET venue_id = NULL WHERE id = 100').run()
    const blocked = await publishSection(db, store, 1, 10, {
      environment: 'test',
      now: NOW1
    })
    expect(blocked.result).toBe('blocked')
    expect(blocked.issues.some((issue) => issue.code === 'missing-venue')).toBe(true)
    expect(await store.getMeta('section', key)).toBeNull()

    db.prepare('UPDATE slots SET venue_id = 1 WHERE id = 100').run()
    db.prepare('UPDATE slots SET constraint_override = 1 WHERE id = 100').run()
    const needsConfirm = await publishSection(db, store, 1, 10, {
      environment: 'test',
      now: NOW1
    })
    expect(needsConfirm.result).toBe('needs_confirmation')
    expect(needsConfirm.warnings.some((issue) => issue.code === 'constraint-override')).toBe(true)
    expect(await store.getMeta('section', key)).toBeNull()

    const confirmed = await publishSection(db, store, 1, 10, {
      environment: 'test',
      confirmWarnings: true,
      now: NOW2
    })
    expect(confirmed.result).toBe('published')
    expect(confirmed.revision).toBe(1)
    expect(await store.getMeta('section', key)).toMatchObject({ revision: 1, isPublished: true })
  })

  it('records last_error on a failed attempt without changing a published row status', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    const published = await publishSection(db, store, 1, 10, {
      environment: 'test',
      now: NOW1
    })
    const key = published.schedule_key
    db.prepare('UPDATE slots SET venue_id = 5 WHERE id = 100').run()

    const failingStore = {
      ...store,
      async upsert() {
        throw new Error('cannot reach mongodb://user:secretPass@example.net/db')
      }
    }
    const failed = await publishSection(db, failingStore, 1, 10, {
      environment: 'test',
      now: NOW2
    })
    expect(failed.result).toBe('failed')
    expect(failed.error).toContain('[redacted]')
    expect(failed.error).not.toContain('secretPass')

    const row = db
      .prepare("SELECT * FROM publications WHERE environment = 'test' AND schedule_key = ?")
      .get(key)
    expect(row.status).toBe('published')
    expect(row.revision).toBe(1)
    expect(row.content_hash).toBe(published.content_hash)
    expect(row.last_error).toContain('[redacted]')
    expect(row.last_attempt_at).toBe(NOW2)

    const status = statusByKey(getTimetablePublishStatuses(db, 1, 'test'), key)
    expect(status.status).toBe('changes_pending')
    expect(status.failed).toBe(true)
    expect(status.last_error).toContain('[redacted]')

    const serverDoc = await store.getDocument('section', key)
    expect(serverDoc).toMatchObject({
      revision: 1,
      isPublished: true,
      contentHash: published.content_hash
    })
    const failedLogs = db.prepare("SELECT * FROM publish_log WHERE result = 'failed'").all()
    expect(failedLogs.length).toBeGreaterThan(0)
    expect(failedLogs.some((entry) => String(entry.detail).includes('[redacted]'))).toBe(true)
  })

  it('handles a concurrent write from another machine by retrying the CAS', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    const first = await publishSection(db, store, 1, 10, { environment: 'test', now: NOW1 })
    const key = first.schedule_key
    const originalDoc = await store.getDocument('section', key)

    // Local draft changes to B.
    db.prepare('UPDATE slots SET venue_id = 5 WHERE id = 100').run()
    const draftContent = buildSectionDoc(buildPublishSnapshot(db, 1), 10)
    const draftHash = contentHashOf(draftContent)

    let injected = false
    const racingStore = {
      ...store,
      async upsert(kind, document, options) {
        if (!injected && document.scheduleKey === key) {
          injected = true
          const otherDocument = withPublishMetadata(originalDoc, {
            isPublished: true,
            revision: 2,
            publishedAt: NOW2
          })
          const otherResult = await store.upsert('section', otherDocument, {
            expectedRevision: 1
          })
          expect(otherResult.ok).toBe(true)
        }
        return store.upsert(kind, document, options)
      }
    }

    const result = await publishSection(db, racingStore, 1, 10, {
      environment: 'test',
      now: NOW3
    })
    expect(result.result).toBe('published')
    expect(result.revision).toBe(3)
    expect(result.content_hash).toBe(draftHash)
    const finalDoc = await store.getDocument('section', key)
    expect(finalDoc).toMatchObject({
      revision: 3,
      isPublished: true,
      publishedAt: NOW3,
      contentHash: draftHash
    })
  })

  it('bulk publish reports partial failure and retryFailed retries only failed items', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    const failKey = buildSectionDoc(buildPublishSnapshot(db, 1), 10).scheduleKey

    let shouldFail = true
    const flakyStore = {
      ...store,
      async upsert(kind, document, options) {
        if (shouldFail && document.scheduleKey === failKey) {
          throw new Error('simulated outage')
        }
        return store.upsert(kind, document, options)
      }
    }
    const first = await publishAll(db, flakyStore, 1, { environment: 'test', now: NOW1 })
    expect(first.total).toBe(8)
    expect(first.summary).toMatchObject({ published: 7, failed: 1, skipped: 0, blocked: 0 })
    const failedItem = first.results.find((entry) => entry.schedule_key === failKey)
    expect(failedItem.result).toBe('failed')
    expect(failedItem.error).toContain('simulated outage')
    const failedRow = db
      .prepare("SELECT * FROM publications WHERE environment = 'test' AND schedule_key = ?")
      .get(failKey)
    expect(failedRow.status).toBe('failed')
    expect(failedRow.last_error).toContain('simulated outage')
    expect(await store.getMeta('section', failKey)).toBeNull()

    shouldFail = false
    const retry = await publishAll(db, store, 1, {
      environment: 'test',
      now: NOW2,
      retryFailed: true
    })
    expect(retry.total).toBe(1)
    expect(retry.summary).toMatchObject({ published: 1, failed: 0 })
    expect(retry.results[0].schedule_key).toBe(failKey)
    const retriedRow = db
      .prepare("SELECT * FROM publications WHERE environment = 'test' AND schedule_key = ?")
      .get(failKey)
    expect(retriedRow).toMatchObject({ status: 'published', revision: 1, last_error: null })
    const otherRows = db
      .prepare(
        "SELECT * FROM publications WHERE environment = 'test' AND schedule_key != ? AND status = 'published'"
      )
      .all(failKey)
    expect(otherRows).toHaveLength(7)
    expect(otherRows.every((row) => row.revision === 1)).toBe(true)
  })

  it('bulk publish limits concurrency and supports cancellation', async () => {
    const firstDb = createPublishDb()
    cleanups.push(() => firstDb.db.close())
    const base = createMemoryPublishStore()
    let active = 0
    let maxActive = 0
    const slowStore = {
      ...base,
      async upsert(kind, document, options) {
        active += 1
        maxActive = Math.max(maxActive, active)
        await new Promise((resolve) => setTimeout(resolve, 5))
        try {
          return await base.upsert(kind, document, options)
        } finally {
          active -= 1
        }
      }
    }
    const concurrent = await publishAll(firstDb.db, slowStore, 1, {
      environment: 'test',
      now: NOW1,
      concurrency: 2
    })
    expect(concurrent.summary.published).toBe(concurrent.total)
    expect(maxActive).toBeLessThanOrEqual(2)
    expect(maxActive).toBe(2)

    const secondDb = createPublishDb()
    cleanups.push(() => secondDb.db.close())
    const cancelBase = createMemoryPublishStore()
    let cancelled = false
    let calls = 0
    const cancelStore = {
      ...cancelBase,
      async upsert(kind, document, options) {
        calls += 1
        await new Promise((resolve) => setTimeout(resolve, 10))
        if (calls === 1) cancelled = true
        return cancelBase.upsert(kind, document, options)
      }
    }
    const cancelledRun = await publishAll(secondDb.db, cancelStore, 1, {
      environment: 'test',
      now: NOW1,
      concurrency: 1,
      isCancelled: () => cancelled
    })
    expect(cancelledRun.cancelled).toBe(true)
    expect(cancelledRun.summary.published).toBe(1)
    expect(cancelledRun.summary.cancelled).toBe(cancelledRun.total - 1)
    expect(calls).toBe(1)
    expect(
      secondDb.db
        .prepare("SELECT COUNT(*) AS count FROM publish_log WHERE action = 'publish_bulk' AND result = 'cancelled'")
        .get().count
    ).toBe(1)
  })

  it('shows removed_from_draft for deleted sections/teachers and No classes for unused teachers', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()

    const sectionPub = await publishSection(db, store, 1, 10, {
      environment: 'test',
      now: NOW1
    })
    // Teacher 4 (VB) is only used by slot 104; deleting the teacher removes
    // their schedule from the master list. Teacher 6 (ROS) has no classes.
    const teacherPub = await publishTeacher(db, store, 1, 4, {
      environment: 'test',
      now: NOW1
    })
    expect(teacherPub.result).toBe('published')

    db.prepare('DELETE FROM slot_teachers WHERE slot_id = 104').run()
    db.prepare('DELETE FROM sections WHERE id = 10').run()
    db.prepare('DELETE FROM teachers WHERE id = 4').run()

    const statuses = getTimetablePublishStatuses(db, 1, 'test')
    const removedSection = statusByKey(statuses, sectionPub.schedule_key)
    expect(removedSection).toMatchObject({
      status: 'removed_from_draft',
      draft_hash: null,
      section_id: null
    })
    const removedTeacher = statusByKey(statuses, teacherPub.schedule_key)
    expect(removedTeacher).toMatchObject({
      status: 'removed_from_draft',
      draft_hash: null,
      kind: 'teacher'
    })
    const unusedTeacher = statuses.statuses.find(
      (entry) => entry.kind === 'teacher' && entry.teacher_id === 6
    )
    expect(unusedTeacher).toMatchObject({ status: 'not_published', has_classes: false })

    const unpublish = await unpublishSchedule(db, store, {
      timetableId: 1,
      kind: 'section',
      scheduleKey: sectionPub.schedule_key,
      environment: 'test',
      now: NOW2
    })
    expect(unpublish.result).toBe('unpublished')
    expect(unpublish.revision).toBe(2)
    const after = getTimetablePublishStatuses(db, 1, 'test')
    expect(statusByKey(after, sectionPub.schedule_key)).toBeUndefined()
  })

  it('bulk unpublish and republish handle per-item retryFailed', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    const published = await publishAll(db, store, 1, { environment: 'test', now: NOW1 })
    expect(published.summary.published).toBe(8)

    const failKey = (await store.listKeys('section'))[0].scheduleKey
    let failOnce = true
    const flakyStore = {
      ...store,
      async setPublished(kind, scheduleKey, patch, options) {
        if (failOnce && scheduleKey === failKey) throw new Error('unpublish outage')
        return store.setPublished(kind, scheduleKey, patch, options)
      }
    }
    const firstUnpublish = await unpublishAll(db, flakyStore, 1, {
      environment: 'test',
      now: NOW2
    })
    expect(firstUnpublish.total).toBe(8)
    expect(firstUnpublish.summary).toMatchObject({ unpublished: 7, failed: 1 })
    const failedRow = db
      .prepare("SELECT * FROM publications WHERE environment = 'test' AND schedule_key = ?")
      .get(failKey)
    expect(failedRow).toMatchObject({ status: 'published', last_error: 'unpublish outage' })

    failOnce = false
    const retry = await unpublishAll(db, store, 1, {
      environment: 'test',
      now: NOW3,
      retryFailed: true
    })
    expect(retry.total).toBe(1)
    expect(retry.summary.unpublished).toBe(1)
    expect(retry.results[0].schedule_key).toBe(failKey)

    const republished = await republishAll(db, store, 1, {
      environment: 'test',
      now: NOW4
    })
    expect(republished.total).toBe(8)
    expect(republished.summary.republished).toBe(8)
    const statuses = getTimetablePublishStatuses(db, 1, 'test')
    expect(statuses.counts.published).toBe(8)
    const again = await republishAll(db, store, 1, {
      environment: 'test',
      now: NOW4
    })
    expect(again.total).toBe(0)
  })

  it('locks identity only after a production publish', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const testStore = createMemoryPublishStore()
    const productionStore = createMemoryPublishStore()

    await publishSection(db, testStore, 1, 10, { environment: 'test', now: NOW1 })
    expect(() => db.prepare("UPDATE sections SET branch = 'ECE' WHERE id = 10").run()).not.toThrow()
    db.prepare("UPDATE sections SET branch = 'CSE' WHERE id = 10").run()
    expect(() =>
      db.prepare("UPDATE timetables SET academic_year = '2027-2028' WHERE id = 1").run()
    ).not.toThrow()
    expect(() =>
      db.prepare("UPDATE app_settings SET value = 'ABC' WHERE key = 'college_code'").run()
    ).not.toThrow()
    db.prepare("UPDATE app_settings SET value = 'XYZ' WHERE key = 'college_code'").run()
    db.prepare("UPDATE timetables SET academic_year = '2026-2027' WHERE id = 1").run()

    const production = await publishSection(db, productionStore, 1, 10, {
      environment: 'production',
      now: NOW2
    })
    expect(production.result).toBe('published')
    expect(() => db.prepare("UPDATE sections SET branch = 'ECE' WHERE id = 10").run()).toThrow(
      /locked/i
    )
    expect(() =>
      db.prepare("UPDATE timetables SET academic_year = '2028-2029' WHERE id = 1").run()
    ).toThrow(/locked/i)
    expect(() =>
      db.prepare("UPDATE app_settings SET value = 'ABC' WHERE key = 'college_code'").run()
    ).toThrow(/locked/i)

    // The test environment publication is separate and remains published.
    const testStatuses = getTimetablePublishStatuses(db, 1, 'test')
    const testKey = buildSectionDoc(buildPublishSnapshot(db, 1), 10).scheduleKey
    expect(statusByKey(testStatuses, testKey).status).toBe('published')
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM publications WHERE environment = 'test'").get().count
    ).toBe(1)
    expect(
      db
        .prepare("SELECT COUNT(*) AS count FROM publications WHERE environment = 'production'")
        .get().count
    ).toBe(1)
  })
})
