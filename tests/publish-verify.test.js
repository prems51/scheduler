import { afterEach, describe, expect, it } from 'vitest'
import { buildSectionDoc, buildTeacherDoc } from '../desktop-shared/publishPayload.js'
import {
  classifyServerDrift,
  keyBelongsToCollegeYear
} from '../desktop-shared/publishVerify.js'
import { buildPublishSnapshot } from '../src/main/identityApi.js'
import { withPublishMetadata } from '../src/main/publishHash.js'
import {
  publishAll,
  publishSection,
  unpublishSchedule
} from '../src/main/publishService.js'
import { createMemoryPublishStore } from '../src/main/publishStoreMemory.js'
import { applyServerFix, verifyWithServer } from '../src/main/publishVerifyApi.js'
import { createPublishDb } from './helpers/publish-db.js'

const NOW1 = '2026-12-25T10:30:00.000Z'
const NOW2 = '2026-12-25T11:00:00.000Z'

function issueKeys(report) {
  return report.entries.map((entry) => `${entry.kind}:${entry.schedule_key}:${entry.issue}`)
}

describe('publishVerify pure helpers', () => {
  it('matches schedule keys to college and academic year', () => {
    expect(keyBelongsToCollegeYear('section', 'XYZ|BTECH|CSE|5|B|2026-2027', 'xyz', '2026-2027')).toBe(true)
    expect(keyBelongsToCollegeYear('section', 'XYZ|BTECH|CSE|5|B|2027-2028', 'XYZ', '2026-2027')).toBe(false)
    expect(keyBelongsToCollegeYear('teacher', 'XYZ|KN|2026-2027|ODD', 'XYZ', '2026-2027')).toBe(true)
    expect(keyBelongsToCollegeYear('teacher', 'XYZ|KN|2026-2027|EVEN', 'XYZ', '2026-2027')).toBe(true)
    expect(keyBelongsToCollegeYear('teacher', 'ABC|KN|2026-2027|ODD', 'XYZ', '2026-2027')).toBe(false)
    expect(keyBelongsToCollegeYear('teacher', 'XYZ|KN|2026-2027', 'XYZ', '2026-2027')).toBe(false)
    expect(keyBelongsToCollegeYear('teacher', 'XYZ|KN|2026-2027|ODD', '', '')).toBe(false)
  })

  it('classifies missing, mismatched and unknown server documents', () => {
    const report = classifyServerDrift({
      localRows: [
        { kind: 'section', schedule_key: 'XYZ|BTECH|CSE|5|B|2026-2027', status: 'published', revision: 2, content_hash: 'h1' },
        { kind: 'section', schedule_key: 'XYZ|BTECH|CSE|5|C|2026-2027', status: 'published', revision: 1, content_hash: 'h2' }
      ],
      draftKeys: [
        { kind: 'section', scheduleKey: 'XYZ|BTECH|CSE|5|B|2026-2027' },
        { kind: 'section', scheduleKey: 'XYZ|BTECH|CSE|5|C|2026-2027' }
      ],
      server: {
        section: [
          { scheduleKey: 'XYZ|BTECH|CSE|5|B|2026-2027', revision: 2, contentHash: 'other', isPublished: true },
          { scheduleKey: 'XYZ|BTECH|CSE|5|Z|2026-2027', revision: 1, contentHash: 'h9', isPublished: true },
          { scheduleKey: 'XYZ|BTECH|CSE|5|Y|2027-2028', revision: 1, contentHash: 'h8', isPublished: true }
        ],
        teacher: []
      },
      collegeCode: 'XYZ',
      academicYear: '2026-2027'
    })
    const issues = Object.fromEntries(
      report.entries.map((entry) => [entry.schedule_key, entry.issue])
    )
    expect(issues['XYZ|BTECH|CSE|5|B|2026-2027']).toBe('hash_mismatch')
    expect(issues['XYZ|BTECH|CSE|5|C|2026-2027']).toBe('missing_on_server')
    expect(issues['XYZ|BTECH|CSE|5|Z|2026-2027']).toBe('unknown_on_server')
    expect(issues['XYZ|BTECH|CSE|5|Y|2027-2028']).toBeUndefined()
    expect(report.drift_count).toBe(3)
    const unknown = report.entries.find((entry) => entry.issue === 'unknown_on_server')
    expect(unknown.fixes.map((fix) => fix.action)).toEqual(['unpublish_remote'])
  })
})

describe('publish verify with the fake store', () => {
  const cleanups = []
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup()
  })

  it('reports no drift after publishing every schedule', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    await publishAll(db, store, 1, { environment: 'test', now: NOW1 })
    const report = await verifyWithServer(db, store, 1, 'test')
    expect(report).toMatchObject({
      timetable_id: 1,
      environment: 'test',
      drift_count: 0,
      checked: 8
    })
    expect(report.entries).toEqual([])
  })

  it('reports a missing server document and applies safe fixes', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const publishedStore = createMemoryPublishStore()
    const published = await publishSection(db, publishedStore, 1, 10, {
      environment: 'test',
      now: NOW1
    })
    const emptyStore = createMemoryPublishStore()

    const report = await verifyWithServer(db, emptyStore, 1, 'test')
    expect(issueKeys(report)).toContain(`section:${published.schedule_key}:missing_on_server`)
    const entry = report.entries.find((item) => item.schedule_key === published.schedule_key)
    expect(entry.fixes.map((fix) => fix.action)).toEqual(['republish', 'forget_local'])

    const repaired = await applyServerFix(db, emptyStore, {
      timetableId: 1,
      environment: 'test',
      kind: 'section',
      scheduleKey: published.schedule_key,
      action: 'republish',
      now: NOW2
    })
    expect(repaired.result).toMatchObject({ result: 'republished', revision: 1 })
    const afterRepair = await verifyWithServer(db, emptyStore, 1, 'test')
    expect(afterRepair.entries.some((item) => item.schedule_key === published.schedule_key)).toBe(false)

    // forget_local clears the local published record without touching timetable data.
    const localStore = createMemoryPublishStore()
    await publishSection(db, localStore, 1, 10, { environment: 'test', now: NOW1 })
    const secondEmpty = createMemoryPublishStore()
    const second = await verifyWithServer(db, secondEmpty, 1, 'test')
    expect(second.entries.length).toBe(1)
    const forgotten = await applyServerFix(db, secondEmpty, {
      timetableId: 1,
      environment: 'test',
      kind: 'section',
      scheduleKey: published.schedule_key,
      action: 'forget_local'
    })
    expect(forgotten.cleared).toBe(1)
    const row = db
      .prepare("SELECT * FROM publications WHERE environment = 'test' AND schedule_key = ?")
      .get(published.schedule_key)
    expect(row).toMatchObject({ status: 'draft', revision: 0, content_hash: null })
    const sections = db
      .prepare('SELECT COUNT(*) AS count FROM sections WHERE timetable_id = 1')
      .get().count
    expect(sections).toBeGreaterThan(0)
    const third = await verifyWithServer(db, secondEmpty, 1, 'test')
    expect(third.entries).toEqual([])
  })

  it('reports hash and revision drift and adopts the server version', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    const published = await publishSection(db, store, 1, 10, { environment: 'test', now: NOW1 })
    const key = published.schedule_key

    db.prepare(
      "UPDATE publications SET content_hash = 'stale-hash' WHERE environment = 'test' AND schedule_key = ?"
    ).run(key)
    const hashReport = await verifyWithServer(db, store, 1, 'test')
    const hashEntry = hashReport.entries.find((entry) => entry.schedule_key === key)
    expect(hashEntry.issue).toBe('hash_mismatch')
    expect(hashEntry.fixes.map((fix) => fix.action)).toEqual(['republish', 'adopt_server'])

    const adopted = await applyServerFix(db, store, {
      timetableId: 1,
      environment: 'test',
      kind: 'section',
      scheduleKey: key,
      action: 'adopt_server'
    })
    expect(adopted.local).toMatchObject({
      status: 'published',
      revision: 1,
      content_hash: published.content_hash
    })
    expect((await verifyWithServer(db, store, 1, 'test')).entries).toEqual([])

    db.prepare(
      "UPDATE publications SET revision = 99 WHERE environment = 'test' AND schedule_key = ?"
    ).run(key)
    const revisionReport = await verifyWithServer(db, store, 1, 'test')
    expect(revisionReport.entries.find((entry) => entry.schedule_key === key).issue).toBe(
      'revision_mismatch'
    )
    await applyServerFix(db, store, {
      timetableId: 1,
      environment: 'test',
      kind: 'section',
      scheduleKey: key,
      action: 'adopt_server'
    })
    expect((await verifyWithServer(db, store, 1, 'test')).entries).toEqual([])
  })

  it('reports state drift, untracked draft keys and unknown server documents', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    const snapshot = buildPublishSnapshot(db, 1)

    // Known draft section published directly on the server, never tracked locally.
    const sectionKey = buildSectionDoc(snapshot, 11).scheduleKey
    await store.upsert(
      'section',
      withPublishMetadata(buildSectionDoc(snapshot, 11), {
        isPublished: true,
        revision: 4,
        publishedAt: NOW1
      }),
      { expectedRevision: null }
    )

    // Untracked teacher key in the draft.
    const teacherKey = buildTeacherDoc(snapshot, 1).scheduleKey
    await store.upsert(
      'teacher',
      withPublishMetadata(buildTeacherDoc(snapshot, 1), {
        isPublished: true,
        revision: 2,
        publishedAt: NOW1
      }),
      { expectedRevision: null }
    )

    // Unknown section document for the same college and year.
    const unknownKey = 'XYZ|BTECH|CSE|5|Z|2026-2027'
    await store.upsert(
      'section',
      {
        scheduleKey: unknownKey,
        isPublished: true,
        revision: 1,
        contentHash: 'ghost',
        publishedAt: NOW1,
        schemaVersion: 1
      },
      { expectedRevision: null }
    )
    // Other year and other college must be ignored.
    await store.upsert(
      'section',
      { scheduleKey: 'XYZ|BTECH|CSE|5|Y|2027-2028', isPublished: true, revision: 1, contentHash: 'y', publishedAt: NOW1 },
      { expectedRevision: null }
    )
    await store.upsert(
      'section',
      { scheduleKey: 'ABC|BTECH|CSE|5|Y|2026-2027', isPublished: true, revision: 1, contentHash: 'a', publishedAt: NOW1 },
      { expectedRevision: null }
    )

    const report = await verifyWithServer(db, store, 1, 'test')
    const byKey = Object.fromEntries(report.entries.map((entry) => [entry.schedule_key, entry]))
    expect(byKey[sectionKey].issue).toBe('untracked_on_server')
    expect(byKey[sectionKey].in_draft).toBe(true)
    expect(byKey[teacherKey].issue).toBe('untracked_on_server')
    expect(byKey[unknownKey].issue).toBe('unknown_on_server')
    expect(byKey[unknownKey].in_draft).toBe(false)
    expect(byKey['XYZ|BTECH|CSE|5|Y|2027-2028']).toBeUndefined()
    expect(byKey['ABC|BTECH|CSE|5|Y|2026-2027']).toBeUndefined()

    // Adopt the untracked section into local records.
    const adopted = await applyServerFix(db, store, {
      timetableId: 1,
      environment: 'test',
      kind: 'section',
      scheduleKey: sectionKey,
      action: 'adopt_server'
    })
    expect(adopted.local).toMatchObject({ status: 'published', revision: 4 })
    expect((await store.getMeta('section', sectionKey)).revision).toBe(4)

    // Unpublish the unknown remote document safely (never deleted).
    await applyServerFix(db, store, {
      timetableId: 1,
      environment: 'test',
      kind: 'section',
      scheduleKey: unknownKey,
      action: 'unpublish_remote',
      now: NOW2
    })
    expect(await store.getMeta('section', unknownKey)).toMatchObject({
      isPublished: false,
      revision: 2
    })
    const after = await verifyWithServer(db, store, 1, 'test')
    expect(after.entries.some((entry) => entry.schedule_key === unknownKey)).toBe(false)
  })

  it('reports state mismatch when the server was withdrawn and fixes it', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    const published = await publishSection(db, store, 1, 10, { environment: 'test', now: NOW1 })
    await store.setPublished(
      'section',
      published.schedule_key,
      { isPublished: false, revision: 2, publishedAt: NOW2 },
      { expectedRevision: 1 }
    )
    const report = await verifyWithServer(db, store, 1, 'test')
    const entry = report.entries.find((item) => item.schedule_key === published.schedule_key)
    expect(entry.issue).toBe('state_mismatch')
    expect(entry.fixes.map((fix) => fix.action)).toEqual(['republish', 'adopt_server'])

    const adopted = await applyServerFix(db, store, {
      timetableId: 1,
      environment: 'test',
      kind: 'section',
      scheduleKey: published.schedule_key,
      action: 'adopt_server'
    })
    expect(adopted.local).toMatchObject({ status: 'draft', revision: 2 })
    expect((await verifyWithServer(db, store, 1, 'test')).entries).toEqual([])

    const unpublished = await unpublishSchedule(db, store, {
      timetableId: 1,
      kind: 'section',
      scheduleKey: published.schedule_key,
      environment: 'test',
      now: NOW2
    })
    expect(unpublished.result).toBe('skipped')
  })

  it('returns a clear message when the server login is rejected', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const failingStore = {
      async listKeys() {
        const error = new Error('Authentication failed.')
        error.code = 18
        throw error
      }
    }
    await expect(verifyWithServer(db, failingStore, 1, 'test')).rejects.toThrow(
      /rejected the login/i
    )
  })
})
