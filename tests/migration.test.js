import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { LATEST_VERSION, MIGRATIONS, backupPathFor, migrate, schemaVersion } from '../src/main/migrations.js'
import { replaceDatabaseFile } from '../src/main/backupCore.js'

const here = fileURLToPath(new URL('.', import.meta.url))
const legacySql = readFileSync(join(here, 'fixtures', 'schema-v0.sql'), 'utf8')
const v2Sql = readFileSync(join(here, 'fixtures', 'schema-v2.sql'), 'utf8')
const schemaSql = readFileSync(join(here, '..', 'schema.sql'), 'utf8')

/** Structural schema snapshot: tables, columns, foreign keys, indexes, triggers. */
function schemaSnapshot(db) {
  const objects = db
    .prepare("SELECT type, name, tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all()
  const tables = objects
    .filter((entry) => entry.type === 'table')
    .map((entry) => entry.name)
    .sort()
  const tableInfo = {}
  const indexes = {}
  const fks = {}
  for (const table of tables) {
    tableInfo[table] = db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((column) => ({
        name: column.name,
        type: column.type,
        notnull: column.notnull,
        dflt_value: column.dflt_value,
        pk: column.pk
      }))
    const list = db.prepare(`PRAGMA index_list(${table})`).all()
    indexes[table] = list
      .map((entry) => ({
        name: entry.origin === 'c' ? entry.name : null,
        unique: entry.unique,
        origin: entry.origin,
        columns: db
          .prepare(`PRAGMA index_info(${entry.name})`)
          .all()
          .map((column) => column.name)
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    fks[table] = db
      .prepare(`PRAGMA foreign_key_list(${table})`)
      .all()
      .map((row) => ({
        table: row.table,
        from: row.from,
        to: row.to,
        on_delete: row.on_delete,
        on_update: row.on_update
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  }
  const triggers = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name")
    .all()
    .map((row) => ({ name: row.name, sql: row.sql.replace(/\s+/g, ' ').trim() }))
  return { objects, tables, tableInfo, indexes, fks, triggers }
}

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
    expect(report.applied).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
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
    expect(tables).toEqual(
      expect.arrayContaining([
        'availability',
        'availability_notes',
        'app_settings',
        'publications',
        'publish_log'
      ])
    )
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
      period_count: 8,
      academic_year: null
    })
    expect(
      db.prepare('SELECT course, branch FROM sections WHERE id = ?').get(ids.sectionId)
    ).toEqual({ course: null, branch: null })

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
    // availability), v3 (before per-timetable timings), v4 (before period count),
    // v5 (before publish identity), v6 (before publish environments) and
    // v8 (before the timetable semester type).
    expect(report.backups).toHaveLength(8)
    for (const backupPath of report.backups) expect(existsSync(backupPath)).toBe(true)
    expect(report.backups[0]).toContain('timetable.backup-v1-')
    expect(report.backups[1]).toContain('timetable.backup-v2-')
    expect(report.backups[2]).toContain('timetable.backup-v3-')
    expect(report.backups[3]).toContain('timetable.backup-v4-')
    expect(report.backups[4]).toContain('timetable.backup-v5-')
    expect(report.backups[5]).toContain('timetable.backup-v6-')
    expect(report.backups[6]).toContain('timetable.backup-v7-')
    expect(report.backups[7]).toContain('timetable.backup-v8-')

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

    // The fifth backup is v4: period count exists, publish identity does not.
    const fifthBackup = new Database(report.backups[4])
    const fifthColumns = fifthBackup
      .prepare('PRAGMA table_info(timetables)')
      .all()
      .map((c) => c.name)
    expect(fifthColumns).toContain('period_count')
    expect(fifthColumns).not.toContain('academic_year')
    expect(
      fifthBackup
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'publications'")
        .get()
    ).toBeUndefined()
    fifthBackup.close()

    // The sixth backup is v5: publish tables exist, environment column does not.
    const sixthBackup = new Database(report.backups[5])
    const sixthPubColumns = sixthBackup
      .prepare('PRAGMA table_info(publications)')
      .all()
      .map((c) => c.name)
    expect(sixthPubColumns).toContain('schedule_key')
    expect(sixthPubColumns).not.toContain('environment')
    sixthBackup.close()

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
    expect(report.applied).toEqual([3, 4, 5, 6, 7, 8])
    expect(report.version).toBe(LATEST_VERSION)
    expect(report.backups).toHaveLength(6)
    expect(report.backups[0]).toContain('timetable.backup-v3-')
    expect(report.backups[1]).toContain('timetable.backup-v4-')
    expect(report.backups[2]).toContain('timetable.backup-v5-')
    expect(report.backups[3]).toContain('timetable.backup-v6-')
    expect(report.backups[4]).toContain('timetable.backup-v7-')
    expect(report.backups[5]).toContain('timetable.backup-v8-')
    expect(existsSync(report.backups[0])).toBe(true)
    expect(existsSync(report.backups[1])).toBe(true)
    expect(existsSync(report.backups[2])).toBe(true)
    expect(existsSync(report.backups[3])).toBe(true)
    expect(existsSync(report.backups[4])).toBe(true)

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
    expect(restoredReport.applied).toEqual([3, 4, 5, 6, 7, 8])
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
    expect(report.applied).toEqual([4, 5, 6, 7, 8])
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

  it('migrates a v4 database with data to v6 without losing data or inventing identity', () => {
    const db = new Database(':memory:')
    cleanups.push(() => db.close())
    db.pragma('foreign_keys = ON')
    db.exec(v2Sql)
    db.pragma('user_version = 2')
    const insert = (sql, ...params) => Number(db.prepare(sql).run(...params).lastInsertRowid)
    const timetableId = insert(
      'INSERT INTO timetables (title, coordinator, convener) VALUES (?, ?, ?)',
      'V4 Timetable',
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
      `INSERT INTO slots (section_id, day, start_period, span, kind, subject_id, venue_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      sectionId,
      1,
      1,
      1,
      'L',
      subjectId,
      venueId
    )
    insert('INSERT INTO slot_teachers (slot_id, teacher_id) VALUES (1, ?)', teacherId)
    insert(
      `INSERT INTO availability (timetable_id, target_type, target_id, day, period, level)
       VALUES (?, 'teacher', ?, 2, 3, 'cannot')`,
      timetableId,
      teacherId
    )
    for (const migration of MIGRATIONS.filter(
      (entry) => entry.version > 2 && entry.version <= 4
    )) {
      db.transaction(() => {
        migration.up(db)
        db.pragma(`user_version = ${migration.version}`)
      })()
    }
    expect(schemaVersion(db)).toBe(4)

    const slotsBefore = db.prepare('SELECT * FROM slots ORDER BY id').all()
    const sectionsBefore = db.prepare('SELECT * FROM sections ORDER BY id').all()
    const availabilityBefore = db.prepare('SELECT * FROM availability ORDER BY day, period').all()

    const report = migrate(db)
    expect(report.applied).toEqual([5, 6, 7, 8])
    expect(report.version).toBe(LATEST_VERSION)

    // Existing data is untouched and new identity columns stay NULL.
    expect(db.prepare('SELECT * FROM slots ORDER BY id').all()).toEqual(slotsBefore)
    expect(db.prepare('SELECT * FROM availability ORDER BY day, period').all()).toEqual(
      availabilityBefore
    )
    expect(db.prepare('SELECT * FROM sections ORDER BY id').all()).toEqual(
      sectionsBefore.map((section) => ({ ...section, course: null, branch: null }))
    )
    expect(db.prepare('SELECT * FROM timetables WHERE id = ?').get(timetableId)).toMatchObject({
      title: 'V4 Timetable',
      start_time: '09:05',
      period_minutes: 55,
      lunch_minutes: 55,
      period_count: 8,
      academic_year: null,
      semester_type: null
    })

    // New tables exist and are empty; no values are invented.
    expect(db.prepare('SELECT COUNT(*) AS count FROM publications').get().count).toBe(0)
    expect(db.prepare('SELECT COUNT(*) AS count FROM publish_log').get().count).toBe(0)
    expect(db.prepare('SELECT COUNT(*) AS count FROM app_settings').get().count).toBe(0)
    expect(db.prepare('PRAGMA table_info(publications)').all().map((c) => c.name)).toContain(
      'environment'
    )
    expect(db.pragma('foreign_key_check')).toEqual([])
  })

  it('migrates v5 publications to environment test and allows the same key per environment', () => {
    const db = new Database(':memory:')
    cleanups.push(() => db.close())
    db.pragma('foreign_keys = ON')
    db.exec(v2Sql)
    db.pragma('user_version = 2')
    const timetableId = Number(
      db.prepare('INSERT INTO timetables (title) VALUES (?)').run('V5 Timetable').lastInsertRowid
    )
    for (const migration of MIGRATIONS.filter(
      (entry) => entry.version > 2 && entry.version <= 5
    )) {
      db.transaction(() => {
        migration.up(db)
        db.pragma(`user_version = ${migration.version}`)
      })()
    }
    db.prepare(
      `INSERT INTO publications
         (timetable_id, kind, schedule_key, status, content_hash, revision)
       VALUES (?, 'section', 'MIT|B.TECH|CSE|5|A|2026-2027', 'published', 'hash-a', 3)`
    ).run(timetableId)

    const report = migrate(db)
    expect(report.applied).toEqual([6, 7, 8])
    const oldRow = db.prepare('SELECT * FROM publications WHERE schedule_key = ?').get(
      'MIT|B.TECH|CSE|5|A|2026-2027'
    )
    expect(oldRow).toMatchObject({
      environment: 'test',
      status: 'published',
      content_hash: 'hash-a',
      revision: 3,
      timetable_id: timetableId
    })

    // The same schedule key can now exist once in each environment, but not twice in one.
    db.prepare(
      `INSERT INTO publications (timetable_id, kind, environment, schedule_key, status)
       VALUES (?, 'section', 'production', 'MIT|B.TECH|CSE|5|A|2026-2027', 'draft')`
    ).run(timetableId)
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM publications WHERE schedule_key = ?').get(
        'MIT|B.TECH|CSE|5|A|2026-2027'
      ).count
    ).toBe(2)
    expect(() =>
      db.prepare(
        `INSERT INTO publications (timetable_id, kind, environment, schedule_key, status)
         VALUES (?, 'section', 'test', 'MIT|B.TECH|CSE|5|A|2026-2027', 'draft')`
      ).run(timetableId)
    ).toThrow(/UNIQUE/i)
  })

  it('repairs a v6 publish_log that is missing the action column and keeps its rows', () => {
    const { db } = legacyDb()
    cleanups.push(() => db.close())
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 6)) {
      db.transaction(() => {
        migration.up(db)
        db.pragma(`user_version = ${migration.version}`)
      })()
    }
    expect(schemaVersion(db)).toBe(6)

    // Simulate an older publish_log shape with no action column.
    db.exec('DROP TABLE publish_log')
    db.exec(`
      CREATE TABLE publish_log (
        id            INTEGER PRIMARY KEY,
        at            TEXT NOT NULL DEFAULT (datetime('now')),
        schedule_key  TEXT,
        result        TEXT,
        detail        TEXT
      )
    `)
    db.prepare(
      "INSERT INTO publish_log (schedule_key, result, detail) VALUES ('k1', 'ok', '{}')"
    ).run()

    const report = migrate(db)
    expect(report.applied).toEqual([7, 8])
    expect(report.version).toBe(LATEST_VERSION)
    const columns = db.prepare('PRAGMA table_info(publish_log)').all().map((c) => c.name)
    expect(columns).toEqual(
      expect.arrayContaining(['id', 'at', 'action', 'schedule_key', 'result', 'detail'])
    )
    expect(db.prepare('SELECT * FROM publish_log').all()).toMatchObject([
      { id: 1, action: 'legacy', schedule_key: 'k1', result: 'ok', detail: '{}' }
    ])

    // The log writer works again.
    db.prepare('INSERT INTO publish_log (action, schedule_key, result) VALUES (?, ?, ?)').run(
      'publish',
      'k2',
      'ok'
    )
    expect(db.prepare('SELECT COUNT(*) AS count FROM publish_log').get().count).toBe(2)
  })

  it('fresh schema.sql and a migrated database have the same schema objects', () => {
    const fresh = new Database(':memory:')
    cleanups.push(() => fresh.close())
    fresh.exec(schemaSql)

    const migrated = legacyDb().db
    cleanups.push(() => migrated.close())
    migrate(migrated)

    expect(schemaSnapshot(migrated)).toEqual(schemaSnapshot(fresh))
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
