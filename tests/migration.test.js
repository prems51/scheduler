import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { LATEST_VERSION, backupPathFor, migrate, schemaVersion } from '../src/main/migrations.js'
import { replaceDatabaseFile } from '../src/main/backupCore.js'

const here = fileURLToPath(new URL('.', import.meta.url))
const legacySql = readFileSync(join(here, 'fixtures', 'schema-v0.sql'), 'utf8')
const v2Sql = readFileSync(join(here, 'fixtures', 'schema-v2.sql'), 'utf8')

/** A database exactly as the previous release left it: batch TEXT 'B1'/'B2'. */
function legacyDb() {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  db.exec(legacySql)

  const insert = (sql, ...params) => Number(db.prepare(sql).run(...params).lastInsertRowid)

  const timetableId = insert(
    'INSERT INTO timetables (title, coordinator, convener) VALUES (?, ?, ?)',
    'Students Timetable 2026-27 (Odd Semester)',
    'Ms. Kanchan',
    'Dr. Lalit Mohan Trivedi'
  )
  const teacherId = insert('INSERT INTO teachers (code, name) VALUES (?, ?)', 'KN', 'Ms. Kanchan')
  const subjectId = insert(
    'INSERT INTO subjects (code, name) VALUES (?, ?)',
    'BCS551',
    'DBMS Lab'
  )
  const venueId = insert(
    'INSERT INTO venues (code, kind) VALUES (?, ?)',
    'B-114',
    'lab'
  )
  const sectionId = insert(
    'INSERT INTO sections (timetable_id, semester, name) VALUES (?, ?, ?)',
    timetableId,
    5,
    'B'
  )

  const batch1 = insert(
    `INSERT INTO slots (section_id, day, start_period, span, kind, subject_id, batch, venue_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    sectionId,
    1,
    3,
    2,
    'P',
    subjectId,
    'B1',
    venueId
  )
  const batch2 = insert(
    `INSERT INTO slots (section_id, day, start_period, span, kind, subject_id, batch, venue_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    sectionId,
    1,
    5,
    2,
    'P',
    subjectId,
    'B2',
    venueId
  )
  const whole = insert(
    `INSERT INTO slots (section_id, day, start_period, span, kind, subject_id, batch, venue_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    sectionId,
    2,
    1,
    1,
    'L',
    subjectId,
    null,
    venueId
  )
  const activity = insert(
    `INSERT INTO slots (section_id, day, start_period, span, kind, subject_id, batch, venue_id, label)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    sectionId,
    6,
    1,
    2,
    'ACTIVITY',
    null,
    null,
    null,
    'Sports'
  )

  insert('INSERT INTO slot_teachers (slot_id, teacher_id) VALUES (?, ?)', batch1, teacherId)
  insert('INSERT INTO slot_teachers (slot_id, teacher_id) VALUES (?, ?)', whole, teacherId)

  return { db, ids: { timetableId, teacherId, subjectId, venueId, sectionId, batch1, batch2, whole, activity } }
}

describe('migrations', () => {
  const cleanups = []

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup()
  })

  it('upgrades a legacy database to batch_no and merge_group without losing data', () => {
    const { db, ids } = legacyDb()
    cleanups.push(() => db.close())

    expect(schemaVersion(db)).toBe(0)

    const report = migrate(db)
    expect(report.applied).toEqual([1, 2, 3, 4])
    expect(report.version).toBe(LATEST_VERSION)
    expect(report.backups).toEqual([]) // in-memory database: nothing to copy

    const columns = db.prepare('PRAGMA table_info(slots)').all().map((column) => column.name)
    expect(columns).toContain('batch_no')
    expect(columns).toContain('merge_group')
    expect(columns).toContain('constraint_override')
    expect(columns).not.toContain('batch')

    // The new availability tables, indexes and cleanup triggers exist too.
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name)
    expect(tables).toEqual(expect.arrayContaining(['availability', 'availability_notes']))
    const triggers = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
      .all()
      .map((row) => row.name)
    expect(triggers).toEqual(
      expect.arrayContaining([
        'trg_teachers_availability',
        'trg_venues_availability',
        'trg_sections_availability'
      ])
    )

    const rows = db.prepare('SELECT * FROM slots ORDER BY id').all()
    expect(rows).toHaveLength(4)

    // Every old timetable gets the classic timings so it looks unchanged.
    const timetableColumns = db.prepare('PRAGMA table_info(timetables)').all().map((c) => c.name)
    expect(timetableColumns).toEqual(
      expect.arrayContaining(['start_time', 'period_minutes', 'lunch_minutes', 'period_count'])
    )
    const timetableRow = db.prepare('SELECT * FROM timetables WHERE id = ?').get(ids.timetableId)
    expect(timetableRow).toMatchObject({
      start_time: '09:05',
      period_minutes: 55,
      lunch_minutes: 55,
      period_count: 8
    })

    const [first, second, whole, activity] = rows
    expect(first).toMatchObject({ id: ids.batch1, batch_no: 1, span: 2, start_period: 3, kind: 'P' })
    expect(second).toMatchObject({ id: ids.batch2, batch_no: 2, span: 2, start_period: 5 })
    expect(whole).toMatchObject({ id: ids.whole, batch_no: null, span: 1, kind: 'L' })
    expect(activity).toMatchObject({ id: ids.activity, batch_no: null, kind: 'ACTIVITY', label: 'Sports' })

    // Teachers and foreign keys survived the table rebuild.
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM slot_teachers').get().count
    ).toBe(2)
    expect(db.pragma('foreign_key_check')).toEqual([])

    // Indexes are all back.
    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'slots'")
      .all()
      .map((row) => row.name)
    expect(indexes).toEqual(
      expect.arrayContaining([
        'idx_slots_day_period',
        'idx_slots_section',
        'idx_slots_venue',
        'idx_slots_merge_group'
      ])
    )
  })

  it('writes a backup file of the existing timetable.db before migrating', () => {
    const { db } = legacyDb()
    const folder = mkdtempSync(join(tmpdir(), 'timetable-migrate-'))

    const file = join(folder, 'timetable.db')
    const onDisk = new Database(file)
    onDisk.exec(legacySql)
    onDisk
      .prepare('INSERT INTO teachers (code, name) VALUES (?, ?)')
      .run('KN', 'Ms. Kanchan')
    onDisk.close()
    db.close()

    const target = new Database(file)
    cleanups.push(() => {
      target.close()
      rmSync(folder, { recursive: true, force: true })
    })
    const report = migrate(target, { dbFile: file })

    // One backup per pending migration: v1 (before round 2), v2 (before
    // availability), v3 (before per-timetable timings) and v4 (before period count).
    expect(report.backups).toHaveLength(4)
    expect(existsSync(report.backups[0])).toBe(true)
    expect(existsSync(report.backups[1])).toBe(true)
    expect(existsSync(report.backups[2])).toBe(true)
    expect(existsSync(report.backups[3])).toBe(true)
    expect(report.backups[0]).toContain('timetable.backup-v1-')
    expect(report.backups[1]).toContain('timetable.backup-v2-')
    expect(report.backups[2]).toContain('timetable.backup-v3-')
    expect(report.backups[3]).toContain('timetable.backup-v4-')

    // The first backup is still the OLD schema with its data.
    const backup = new Database(report.backups[0])
    const backupColumns = backup.prepare('PRAGMA table_info(slots)').all().map((c) => c.name)
    expect(backupColumns).toContain('batch')
    expect(backup.prepare('SELECT COUNT(*) AS count FROM teachers').get().count).toBe(1)
    backup.close()

    // The second backup already has round-2 data but no availability table.
    const secondBackup = new Database(report.backups[1])
    expect(
      secondBackup
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'availability'")
        .get()
    ).toBeUndefined()
    secondBackup.close()

    // The third backup is v2: availability exists, timing columns do not.
    const thirdBackup = new Database(report.backups[2])
    expect(
      thirdBackup
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'availability'")
        .get()
    ).toBeTruthy()
    expect(
      thirdBackup.prepare('PRAGMA table_info(timetables)').all().map((c) => c.name)
    ).not.toContain('start_time')
    thirdBackup.close()

    // The fourth backup is v3: timing columns exist, period_count does not.
    const fourthBackup = new Database(report.backups[3])
    const fourthColumns = fourthBackup
      .prepare('PRAGMA table_info(timetables)')
      .all()
      .map((c) => c.name)
    expect(fourthColumns).toContain('start_time')
    expect(fourthColumns).not.toContain('period_count')
    fourthBackup.close()

    // And the live file is the new schema, with all master data kept.
    expect(schemaVersion(target)).toBe(LATEST_VERSION)
    expect(target.prepare('PRAGMA table_info(slots)').all().map((c) => c.name)).not.toContain('batch')
    expect(target.prepare('SELECT COUNT(*) AS count FROM teachers').get().count).toBe(1)
    expect(
      target.prepare('SELECT COUNT(*) AS count FROM slots').get().count
    ).toBe(0)
  })

  it('migrates a v2 database with slots and availability, keeping every slot row byte-for-byte', () => {
    const folder = mkdtempSync(join(tmpdir(), 'timetable-v2-'))
    const file = join(folder, 'timetable.db')
    const old = new Database(file)
    old.pragma('foreign_keys = ON')
    old.exec(v2Sql)
    old.pragma('user_version = 2')
    const insert = (sql, ...params) => Number(old.prepare(sql).run(...params).lastInsertRowid)
    const timetableId = insert(
      'INSERT INTO timetables (title, coordinator, convener) VALUES (?, ?, ?)',
      'Old Timetable',
      'Ms. Kanchan',
      'Dr. Lalit Mohan Trivedi'
    )
    const teacherId = insert('INSERT INTO teachers (code, name) VALUES (?, ?)', 'KN', 'Ms. Kanchan')
    const subjectId = insert('INSERT INTO subjects (code, name) VALUES (?, ?)', 'BCS501', 'DBMS')
    const venueId = insert('INSERT INTO venues (code, kind) VALUES (?, ?)', 'B-321', 'classroom')
    const sectionId = insert(
      'INSERT INTO sections (timetable_id, semester, name) VALUES (?, ?, ?)',
      timetableId,
      5,
      'B'
    )
    insert(
      `INSERT INTO slots
         (section_id, day, start_period, span, kind, subject_id, batch_no, venue_id, constraint_override)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      sectionId,
      1,
      1,
      1,
      'L',
      subjectId,
      null,
      venueId,
      0
    )
    insert(
      `INSERT INTO slots
         (section_id, day, start_period, span, kind, subject_id, batch_no, venue_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      sectionId,
      1,
      3,
      2,
      'P',
      subjectId,
      1,
      venueId
    )
    insert('INSERT INTO slot_teachers (slot_id, teacher_id) VALUES (1, ?)', teacherId)
    insert(
      `INSERT INTO availability (timetable_id, target_type, target_id, day, period, level)
       VALUES (?, ?, ?, ?, ?, ?)`,
      timetableId,
      'teacher',
      teacherId,
      2,
      3,
      'cannot'
    )
    insert(
      'INSERT INTO availability_notes (timetable_id, target_type, target_id, note) VALUES (?, ?, ?, ?)',
      timetableId,
      'teacher',
      teacherId,
      'Clinic'
    )

    const slotsBefore = old.prepare('SELECT * FROM slots ORDER BY id').all()
    const periodsBefore = old.prepare('SELECT * FROM periods ORDER BY no').all()
    const availabilityBefore = old.prepare('SELECT * FROM availability ORDER BY day, period').all()
    old.close()

    const target = new Database(file)
    cleanups.push(() => target.close())
    const report = migrate(target, { dbFile: file })
    expect(report.applied).toEqual([3, 4])
    expect(report.version).toBe(LATEST_VERSION)
    expect(report.backups).toHaveLength(2)
    expect(report.backups[0]).toContain('timetable.backup-v3-')
    expect(report.backups[1]).toContain('timetable.backup-v4-')
    expect(existsSync(report.backups[0])).toBe(true)
    expect(existsSync(report.backups[1])).toBe(true)

    // The backup is still the old shape, so a restore can be migrated again.
    const backupDb = new Database(report.backups[0], { readonly: true })
    expect(
      backupDb.prepare('PRAGMA table_info(timetables)').all().map((c) => c.name)
    ).not.toContain('start_time')
    backupDb.close()

    const migrated = target.prepare('SELECT * FROM timetables WHERE id = ?').get(timetableId)
    expect(migrated).toMatchObject({
      title: 'Old Timetable',
      start_time: '09:05',
      period_minutes: 55,
      lunch_minutes: 55,
      period_count: 8
    })
    expect(target.prepare('SELECT * FROM slots ORDER BY id').all()).toEqual(slotsBefore)
    expect(target.prepare('SELECT * FROM periods ORDER BY no').all()).toEqual(periodsBefore)
    expect(target.prepare('SELECT * FROM availability ORDER BY day, period').all()).toEqual(
      availabilityBefore
    )
    expect(target.prepare('SELECT COUNT(*) AS count FROM availability_notes').get().count).toBe(1)
    expect(target.pragma('foreign_key_check')).toEqual([])

    // Restoring that pre-v3 backup file and migrating it (startup path) works too.
    const restoredPath = join(folder, 'restored.db')
    replaceDatabaseFile(report.backups[0], restoredPath)
    const restored = new Database(restoredPath)
    cleanups.push(() => restored.close())
    restored.pragma('foreign_keys = ON')
    const restoredReport = migrate(restored)
    expect(restoredReport.applied).toEqual([3, 4])
    expect(
      restored
        .prepare('SELECT start_time, period_minutes, lunch_minutes, period_count FROM timetables WHERE id = ?')
        .get(timetableId)
    ).toEqual({ start_time: '09:05', period_minutes: 55, lunch_minutes: 55, period_count: 8 })
    expect(restored.prepare('SELECT * FROM slots ORDER BY id').all()).toEqual(slotsBefore)
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  })

  it('repairs a v3 database that is missing the timing columns and adds period_count', () => {
    const db = new Database(':memory:')
    cleanups.push(() => db.close())
    db.pragma('foreign_keys = ON')
    db.exec(v2Sql)
    db.pragma('user_version = 3')
    const timetableId = Number(
      db.prepare('INSERT INTO timetables (title) VALUES (?)').run('Broken v3').lastInsertRowid
    )

    const report = migrate(db)
    expect(report.applied).toEqual([4])
    expect(report.version).toBe(LATEST_VERSION)
    const columns = db.prepare('PRAGMA table_info(timetables)').all().map((c) => c.name)
    expect(columns).toEqual(
      expect.arrayContaining(['start_time', 'period_minutes', 'lunch_minutes', 'period_count'])
    )
    expect(
      db
        .prepare(
          'SELECT start_time, period_minutes, lunch_minutes, period_count FROM timetables WHERE id = ?'
        )
        .get(timetableId)
    ).toEqual({ start_time: '09:05', period_minutes: 55, lunch_minutes: 55, period_count: 8 })
  })

  it('is idempotent: a second run does nothing', () => {
    const { db } = legacyDb()
    cleanups.push(() => db.close())

    migrate(db)
    const again = migrate(db)
    expect(again.applied).toEqual([])
    expect(again.version).toBe(LATEST_VERSION)
  })

  it('names backups next to the database, with a filesystem-safe stamp', () => {
    const path = backupPathFor(
      join('C:', 'data', 'timetable.db'),
      1,
      new Date('2026-10-26T10:20:30.400Z')
    )
    expect(path).toContain('timetable.backup-v1-2026-10-26T10-20-30-400Z.db')
    // Only the drive letter may carry a colon; the file name never does.
    const fileName = path.split(/[\\/]/).pop()
    expect(fileName).not.toMatch(/[:]/)
  })
})
