import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { timetablesGet, timetablesList, timetablesSave } from '../src/main/timetableApi.js'
import { getTimingForTimetable } from '../src/main/timetableTiming.js'
import { toEnvelope } from '../src/main/ipcEnvelope.js'
import seedModule from '../scripts/seed-section-b.js'

const here = dirname(fileURLToPath(import.meta.url))
const schemaSql = readFileSync(join(here, '..', 'schema.sql'), 'utf8')
const { seedSectionB } = seedModule

const freshDb = () => {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  db.exec(schemaSql)
  return db
}

describe('timetables timing IPC helpers', () => {
  let db
  afterEach(() => db?.close())

  it('creates a timetable with 09:00 / 60 / 55 and returns computed periods', async () => {
    db = freshDb()
    const row = timetablesSave(db, {
      title: 'Custom timing',
      startTime: '09:00',
      periodMinutes: 60,
      lunchMinutes: 55
    })
    expect(row).toMatchObject({
      start_time: '09:00',
      period_minutes: 60,
      lunch_minutes: 55,
      period_count: 8
    })
    expect(row.periods).toHaveLength(8)
    expect(row.periods[0]).toMatchObject({ no: 1, start: '09:00', end: '10:00' })
    expect(row.periods[3]).toMatchObject({ no: 4, start: '12:00', end: '13:00' })
    expect(row.lunch).toMatchObject({ start: '13:00', end: '13:55' })
    expect(row.periods[7]).toMatchObject({ no: 8, start: '16:55', end: '17:55' })

    const fetched = timetablesGet(db, row.id)
    expect(fetched.start_time).toBe('09:00')
    expect(fetched.periods[4]).toMatchObject({ no: 5, start: '13:55', end: '14:55' })
    expect(fetched.lunch.start).toBe('13:00')

    const listed = timetablesList(db)
    expect(listed).toHaveLength(1)
    expect(listed[0].periods).toHaveLength(8)
    expect(listed[0].lunch.end).toBe('13:55')
    expect(listed[0].slot_count).toBe(0)
    expect(getTimingForTimetable(db, row.id)).toEqual({
      startTime: '09:00',
      periodMinutes: 60,
      lunchMinutes: 55,
      periodCount: 8
    })
  })

  it('creates a timetable with 6 periods and returns only P1-P6', async () => {
    db = freshDb()
    const row = timetablesSave(db, {
      title: 'Six periods',
      startTime: '09:00',
      periodMinutes: 60,
      lunchMinutes: 55,
      periodCount: 6
    })
    expect(row.period_count).toBe(6)
    expect(row.periods).toHaveLength(6)
    expect(row.periods[5]).toMatchObject({ no: 6, start: '14:55', end: '15:55' })
    expect(row.lunch).toMatchObject({ start: '13:00', end: '13:55' })
    expect(getTimingForTimetable(db, row.id).periodCount).toBe(6)
    expect(timetablesGet(db, row.id).periods).toHaveLength(6)
  })

  it('returns { ok:false, error } with a readable message on invalid input', async () => {
    db = freshDb()
    const badStart = await toEnvelope(() =>
      timetablesSave(db, {
        title: 'Bad start',
        startTime: '25:00',
        periodMinutes: 60,
        lunchMinutes: 55
      })
    )
    expect(badStart.ok).toBe(false)
    expect(badStart.error).toMatch(/start time/i)
    expect(db.prepare('SELECT COUNT(*) AS count FROM timetables').get().count).toBe(0)

    const badDuration = await toEnvelope(() =>
      timetablesSave(db, {
        title: 'Bad duration',
        startTime: '09:00',
        periodMinutes: 5,
        lunchMinutes: 55
      })
    )
    expect(badDuration.ok).toBe(false)
    expect(badDuration.error).toMatch(/lecture duration/i)

    const badCount = await toEnvelope(() =>
      timetablesSave(db, {
        title: 'Bad count',
        startTime: '09:00',
        periodMinutes: 60,
        lunchMinutes: 55,
        periodCount: 4
      })
    )
    expect(badCount.ok).toBe(false)
    expect(badCount.error).toMatch(/number of periods/i)

    const overflow = await toEnvelope(() =>
      timetablesSave(db, {
        title: 'Overflow',
        startTime: '14:00',
        periodMinutes: 60,
        lunchMinutes: 120
      })
    )
    expect(overflow.ok).toBe(false)
    expect(overflow.error).toMatch(/midnight|23:59/i)

    // The database CHECK constraints also reject out-of-range direct writes.
    expect(() =>
      db
        .prepare("INSERT INTO timetables (title, period_minutes) VALUES ('x', 5)")
        .run()
    ).toThrow(/CHECK constraint/i)
    expect(() =>
      db
        .prepare("INSERT INTO timetables (title, period_count) VALUES ('x', 4)")
        .run()
    ).toThrow(/CHECK constraint/i)
  })

  it('uses default timing, then inherits the previous timetable on create', () => {
    db = freshDb()
    const first = timetablesSave(db, { title: 'First' })
    expect(first).toMatchObject({
      start_time: '09:05',
      period_minutes: 55,
      lunch_minutes: 55,
      period_count: 8
    })

    const second = timetablesSave(db, {
      title: 'Second',
      startTime: '09:00',
      periodMinutes: 60,
      lunchMinutes: 45,
      periodCount: 6
    })
    expect(second.start_time).toBe('09:00')
    expect(second.period_count).toBe(6)

    const third = timetablesSave(db, { title: 'Third' })
    expect(third).toMatchObject({
      start_time: '09:00',
      period_minutes: 60,
      lunch_minutes: 45,
      period_count: 6
    })
    // Updating without timing fields keeps the row's own values.
    const updated = timetablesSave(db, { id: second.id, title: 'Second renamed' })
    expect(updated).toMatchObject({
      title: 'Second renamed',
      start_time: '09:00',
      period_minutes: 60,
      lunch_minutes: 45,
      period_count: 6
    })
  })

  it('updating timings does not touch any slot row', () => {
    db = freshDb()
    const seeded = seedSectionB(db)
    const before = db.prepare('SELECT * FROM slots ORDER BY id').all()
    const availabilityBefore = db.prepare('SELECT * FROM availability ORDER BY timetable_id, target_type, target_id, day, period').all()

    const updated = timetablesSave(db, {
      id: seeded.timetableId,
      title: 'Students Timetable 2026-27 (Odd Semester)',
      effective_from: '2026-07-14',
      coordinator: 'Ms. Kanchan',
      convener: 'Dr. Lalit Mohan Trivedi',
      startTime: '09:00',
      periodMinutes: 60,
      lunchMinutes: 55
    })
    expect(updated.start_time).toBe('09:00')
    expect(updated.periods[0].start).toBe('09:00')

    const after = db.prepare('SELECT * FROM slots ORDER BY id').all()
    expect(after).toEqual(before)
    expect(
      db.prepare('SELECT * FROM availability ORDER BY timetable_id, target_type, target_id, day, period').all()
    ).toEqual(availabilityBefore)
  })

  it('blocks reducing the period count below a period that still has classes', async () => {
    db = freshDb()
    const seeded = seedSectionB(db)
    const result = await toEnvelope(() =>
      timetablesSave(db, {
        id: seeded.timetableId,
        title: 'Students Timetable 2026-27 (Odd Semester)',
        startTime: '09:05',
        periodMinutes: 55,
        lunchMinutes: 55,
        periodCount: 6
      })
    )
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/P8/)
    expect(timetablesGet(db, seeded.timetableId).period_count).toBe(8)
  })
})
