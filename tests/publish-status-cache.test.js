import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { performance } from 'node:perf_hooks'
import { publishSection } from '../src/main/publishService.js'
import {
  getTimetablePublishStatuses,
  invalidatePublishStatusCache
} from '../src/main/publishStatusApi.js'
import { createMemoryPublishStore } from '../src/main/publishStoreMemory.js'
import { schemaSql } from './helpers/publish-db.js'

function createLargeTimetableDb() {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  db.exec(schemaSql)
  db.prepare(
    `INSERT INTO app_settings (key, value) VALUES ('college_code', 'PERF'), ('college_name', 'Performance College')`
  ).run()
  db.prepare(
    `INSERT INTO timetables
       (id, title, effective_from, academic_year, semester_type, start_time, period_minutes, lunch_minutes, period_count)
     VALUES (1, 'Performance Timetable', '2026-07-01', '2026-2027', 'ODD', '09:00', 60, 55, 6)`
  ).run()

  const insertSection = db.prepare(
    `INSERT INTO sections (id, timetable_id, semester, name, course, branch)
     VALUES (?, 1, ?, ?, 'B.TECH', 'CSE')`
  )
  const names = ['A', 'B', 'C', 'D', 'E']
  for (let id = 1; id <= 25; id += 1) {
    const semester = Math.floor((id - 1) / 5) + 1
    const name = names[(id - 1) % 5]
    insertSection.run(id, semester, name)
  }

  const insertTeacher = db.prepare('INSERT INTO teachers (id, code, name) VALUES (?, ?, ?)')
  for (let id = 1; id <= 70; id += 1) {
    const code = `T${String(id).padStart(2, '0')}`
    insertTeacher.run(id, code, `Teacher ${id}`)
  }

  db.prepare("INSERT INTO subjects (id, code, name) VALUES (1, 'SUB101', 'Subject One')").run()
  const insertVenue = db.prepare('INSERT INTO venues (id, code, kind) VALUES (?, ?, ?)')
  for (let id = 1; id <= 70; id += 1) {
    insertVenue.run(id, `V${id}`, 'classroom')
  }

  const insertSlot = db.prepare(
    `INSERT INTO slots
       (id, section_id, day, start_period, span, kind, subject_id, venue_id, constraint_override)
     VALUES (?, ?, ?, 1, 1, 'L', 1, ?, 0)`
  )
  const insertSlotTeacher = db.prepare(
    'INSERT INTO slot_teachers (slot_id, teacher_id) VALUES (?, ?)'
  )
  for (let index = 0; index < 70; index += 1) {
    const teacherId = index + 1
    const sectionId = (index % 25) + 1
    const day = Math.floor(index / 25) + 1
    const slotId = index + 1
    insertSlot.run(slotId, sectionId, day, teacherId)
    insertSlotTeacher.run(slotId, teacherId)
  }
  return db
}

describe('publish status cache', () => {
  const cleanups = []
  afterEach(() => {
    invalidatePublishStatusCache()
    for (const cleanup of cleanups.splice(0)) cleanup()
  })

  it('computes 25 sections + 70 teachers quickly, caches, and invalidates on change', async () => {
    const db = createLargeTimetableDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()

    const started = performance.now()
    const first = getTimetablePublishStatuses(db, 1, 'test')
    const elapsed = performance.now() - started

    expect(first.statuses).toHaveLength(95)
    expect(first.counts).toMatchObject({
      total: 95,
      not_published: 95,
      published: 0,
      changes_pending: 0
    })
    expect(elapsed).toBeLessThan(500)

    const cached = getTimetablePublishStatuses(db, 1, 'test')
    expect(cached).toBe(first)

    const published = await publishSection(db, store, 1, 1, {
      environment: 'test',
      now: '2026-12-25T10:30:00.000Z'
    })
    expect(published.result).toBe('published')

    const afterChange = getTimetablePublishStatuses(db, 1, 'test')
    expect(afterChange).not.toBe(first)
    const changedEntry = afterChange.statuses.find(
      (entry) => entry.schedule_key === published.schedule_key
    )
    expect(changedEntry.status).toBe('published')
    expect(afterChange.counts.published).toBe(1)
    expect(afterChange.counts.not_published).toBe(94)
  })

  it('returns blocked overlays from validator errors and separated environments', async () => {
    const db = createLargeTimetableDb()
    cleanups.push(() => db.close())
    const store = createMemoryPublishStore()
    const initial = getTimetablePublishStatuses(db, 1, 'test')
    expect(initial.counts.blocked).toBe(0)

    db.prepare('UPDATE slots SET venue_id = NULL WHERE id = 1').run()
    const blocked = getTimetablePublishStatuses(db, 1, 'test')
    expect(blocked.counts.blocked).toBeGreaterThan(0)

    db.prepare('UPDATE slots SET venue_id = 1 WHERE id = 1').run()
    await publishSection(db, store, 1, 1, {
      environment: 'production',
      now: '2026-12-25T10:30:00.000Z'
    })
    const testStatuses = getTimetablePublishStatuses(db, 1, 'test')
    const productionStatuses = getTimetablePublishStatuses(db, 1, 'production')
    const testKey = productionStatuses.statuses.find((entry) => entry.status === 'published')
      .schedule_key
    expect(productionStatuses.counts.published).toBe(1)
    expect(testStatuses.statuses.find((entry) => entry.schedule_key === testKey).status).toBe(
      'not_published'
    )
  })
})
