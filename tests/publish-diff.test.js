import { afterEach, describe, expect, it } from 'vitest'
import { buildSectionDoc } from '../desktop-shared/publishPayload.js'
import { diffScheduleDocs } from '../desktop-shared/publishDiff.js'
import { getScheduleDiff } from '../src/main/publishDiffApi.js'
import { buildPublishSnapshot } from '../src/main/identityApi.js'
import { publishSection } from '../src/main/publishService.js'
import { createMemoryPublishStore } from '../src/main/publishStoreMemory.js'
import { createPublishDb } from './helpers/publish-db.js'

const NOW1 = '2026-12-25T10:30:00.000Z'

function lecture(overrides = {}) {
  return {
    subject: 'BCS501',
    subjectName: 'DBMS',
    typeOf: 'L',
    startTime: '09:05',
    endTime: '10:00',
    teachers: ['KN'],
    venue: 'B-321',
    ...overrides
  }
}

describe('diffScheduleDocs at day/lecture level', () => {
  it('reports added, removed and modified lectures per day', () => {
    const published = {
      title: 'Old title',
      monday: [
        lecture(),
        lecture({ subject: 'BCS502', startTime: '10:00', endTime: '10:55', venue: 'B-322' })
      ],
      tuesday: []
    }
    const draft = {
      title: 'Old title',
      monday: [
        lecture({ venue: 'LAB-1' }),
        lecture({ subject: 'BCS503', startTime: '11:00', endTime: '11:55', venue: 'B-323' })
      ],
      tuesday: [lecture({ subject: 'BCS504', startTime: '09:05', endTime: '10:00' })]
    }
    const diff = diffScheduleDocs(published, draft)
    expect(diff.unchanged).toBe(false)
    expect(diff.total).toBe(4)
    const monday = diff.days.find((day) => day.day === 'monday')
    expect(monday).toMatchObject({ label: 'Monday' })
    expect(monday.added).toHaveLength(1)
    expect(monday.removed).toHaveLength(1)
    expect(monday.modified).toHaveLength(1)
    expect(monday.added[0]).toContain('BCS503')
    expect(monday.removed[0]).toContain('BCS502')
    expect(monday.modified[0].before).toContain('B-321')
    expect(monday.modified[0].after).toContain('LAB-1')
    const tuesday = diff.days.find((day) => day.day === 'tuesday')
    expect(tuesday.added).toHaveLength(1)
    expect(diff.meta_changes).toEqual([])
  })

  it('reports metadata changes and unchanged documents', () => {
    const doc = { title: 'Same', classOC: 'A', monday: [lecture()] }
    expect(diffScheduleDocs(doc, doc)).toEqual({
      unchanged: true,
      total: 0,
      days: [],
      meta_changes: []
    })
    const changed = diffScheduleDocs(
      { ...doc, teachers: [{ code: 'KN', name: 'Ms. Kanchan' }] },
      { ...doc, title: 'New title', teachers: [{ code: 'KN', name: 'Ms. Kanchan' }] }
    )
    expect(changed.unchanged).toBe(false)
    expect(changed.meta_changes).toContainEqual({
      field: 'title',
      before: 'Same',
      after: 'New title'
    })
    expect(changed.meta_changes.map((entry) => entry.field)).toEqual(['title'])
  })

  it('treats a removed draft as removing every lecture and diffs teacher classes', () => {
    const published = { monday: [lecture(), lecture({ subject: 'BCS502' })], tuesday: [] }
    const removed = diffScheduleDocs(published, null)
    expect(removed.unchanged).toBe(false)
    expect(removed.total).toBe(2)
    expect(removed.days[0].removed).toHaveLength(2)

    const teacherPublished = {
      monday: [
        {
          subject: 'BCS501',
          typeOf: 'L',
          startTime: '09:05',
          endTime: '10:00',
          venue: 'B-321',
          classes: [{ course: 'BTECH', branch: 'CSE', semester: 5, section: 'B' }]
        }
      ],
      tuesday: []
    }
    const teacherDraft = {
      monday: [
        {
          ...teacherPublished.monday[0],
          classes: [
            { course: 'BTECH', branch: 'CSE', semester: 5, section: 'B' },
            { course: 'BTECH', branch: 'CSE', semester: 5, section: 'C' }
          ]
        }
      ],
      tuesday: []
    }
    const teacherDiff = diffScheduleDocs(teacherPublished, teacherDraft)
    expect(teacherDiff.total).toBe(1)
    expect(teacherDiff.days[0].modified).toHaveLength(1)
    expect(teacherDiff.days[0].modified[0].after).toContain('C (Sem 5)')
  })
})

describe('getScheduleDiff with the fake store', () => {
  const cleanups = []
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup()
  })

  it('returns unavailable before the first publish and unchanged after it', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    const key = buildSectionDoc(buildPublishSnapshot(db, 1), 10).scheduleKey

    const before = await getScheduleDiff(db, store, 1, 'section', key, 'test')
    expect(before).toMatchObject({ available: false, reason: 'not_published' })

    const published = await publishSection(db, store, 1, 10, {
      environment: 'test',
      now: NOW1
    })
    const after = await getScheduleDiff(db, store, 1, 'section', published.schedule_key, 'test')
    expect(after).toMatchObject({
      available: true,
      unchanged: true,
      total: 0,
      draft_exists: true
    })
    expect(after.published_meta).toMatchObject({ revision: 1, isPublished: true })
  })

  it('shows day/lecture changes after a draft edit and handles a removed draft', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    const published = await publishSection(db, store, 1, 10, {
      environment: 'test',
      now: NOW1
    })
    db.prepare('UPDATE slots SET venue_id = 5 WHERE id = 100').run()

    const diff = await getScheduleDiff(db, store, 1, 'section', published.schedule_key, 'test')
    expect(diff.available).toBe(true)
    expect(diff.unchanged).toBe(false)
    expect(diff.total).toBeGreaterThan(0)
    const modified = diff.days.flatMap((day) => day.modified)
    expect(modified.length).toBeGreaterThan(0)
    expect(modified[0].before).not.toBe(modified[0].after)

    db.prepare('DELETE FROM sections WHERE id = 10').run()
    const removed = await getScheduleDiff(db, store, 1, 'section', published.schedule_key, 'test')
    expect(removed.available).toBe(true)
    expect(removed.draft_exists).toBe(false)
    expect(removed.unchanged).toBe(false)
    expect(removed.total).toBeGreaterThan(0)
  })

  it('reports a missing server document clearly', async () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    const published = await publishSection(db, store, 1, 10, {
      environment: 'test',
      now: NOW1
    })
    const emptyStore = createMemoryPublishStore()
    const diff = await getScheduleDiff(db, emptyStore, 1, 'section', published.schedule_key, 'test')
    expect(diff).toMatchObject({ available: false, reason: 'missing_on_server' })
  })
})
