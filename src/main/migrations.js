// migrations.js — versioned schema migrations, applied on top of whatever the
// user's timetable.db already holds. Runs in the MAIN process (and in tests)
// with a plain better-sqlite3 database: no Electron imports here.
//
// Rules:
//   * PRAGMA user_version says which schema the file has.
//   * A fresh database gets schema.sql (already the final shape) and is stamped
//     with LATEST_VERSION; nothing is migrated.
//   * Every older database gets an automatic backup file first, then each
//     pending migration inside its own transaction.
//   * schema.sql and the migrations must always converge on the same schema.

import { basename, dirname, extname, join } from 'node:path'

export const LATEST_VERSION = 4

/** Table reconstruction shared by the migration and readable on its own. */
const SLOTS_TABLE_V1 = `
CREATE TABLE slots_v1 (
  id              INTEGER PRIMARY KEY,
  section_id      INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  day             INTEGER NOT NULL CHECK (day BETWEEN 1 AND 6),
  start_period    INTEGER NOT NULL REFERENCES periods(no),
  span            INTEGER NOT NULL DEFAULT 1 CHECK (span BETWEEN 1 AND 4),
  kind            TEXT NOT NULL CHECK (kind IN ('L','T','P','ACTIVITY')),
  subject_id      INTEGER REFERENCES subjects(id),
  batch_no        INTEGER CHECK (batch_no IS NULL OR batch_no IN (1, 2)),
  elective_group  TEXT,
  venue_id        INTEGER REFERENCES venues(id),
  label           TEXT,
  merge_group     TEXT,
  CHECK (kind = 'ACTIVITY' OR subject_id IS NOT NULL),
  CHECK (start_period + span - 1 <= 8)
)`

/**
 * Tables, indexes and cleanup triggers for availability requests. Shared by the
 * v2 migration; schema.sql carries the same final shape for fresh installs.
 *
 * Availability belongs to one timetable (one term), so duplicateTimetable()
 * copies availability and availability_notes to the new timetable_id and
 * remaps section targets to the new section ids.
 */
export const AVAILABILITY_SQL = `
CREATE TABLE IF NOT EXISTS availability (
  timetable_id INTEGER NOT NULL REFERENCES timetables(id) ON DELETE CASCADE,
  target_type  TEXT NOT NULL CHECK (target_type IN ('teacher','venue','section')),
  target_id    INTEGER NOT NULL,
  day          INTEGER NOT NULL CHECK (day BETWEEN 1 AND 6),
  period       INTEGER NOT NULL CHECK (period BETWEEN 1 AND 8),
  level        TEXT NOT NULL CHECK (level IN ('cannot','avoid')),
  PRIMARY KEY (timetable_id, target_type, target_id, day, period)
);

CREATE TABLE IF NOT EXISTS availability_notes (
  timetable_id INTEGER NOT NULL REFERENCES timetables(id) ON DELETE CASCADE,
  target_type  TEXT NOT NULL CHECK (target_type IN ('teacher','venue','section')),
  target_id    INTEGER NOT NULL,
  note         TEXT NOT NULL,
  PRIMARY KEY (timetable_id, target_type, target_id)
);

CREATE INDEX IF NOT EXISTS idx_availability_target ON availability (timetable_id, target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_availability_cell   ON availability (timetable_id, day, period);
CREATE INDEX IF NOT EXISTS idx_availability_notes_target ON availability_notes (timetable_id, target_type, target_id);

CREATE TRIGGER IF NOT EXISTS trg_teachers_availability AFTER DELETE ON teachers
BEGIN
  DELETE FROM availability WHERE target_type = 'teacher' AND target_id = OLD.id;
  DELETE FROM availability_notes WHERE target_type = 'teacher' AND target_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_venues_availability AFTER DELETE ON venues
BEGIN
  DELETE FROM availability WHERE target_type = 'venue' AND target_id = OLD.id;
  DELETE FROM availability_notes WHERE target_type = 'venue' AND target_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_sections_availability AFTER DELETE ON sections
BEGIN
  DELETE FROM availability WHERE target_type = 'section' AND target_id = OLD.id;
  DELETE FROM availability_notes WHERE target_type = 'section' AND target_id = OLD.id;
END;
`

function timetableColumns(db) {
  return db
    .prepare('PRAGMA table_info(timetables)')
    .all()
    .map((column) => column.name)
}

/**
 * Adds the v3 timing columns when they are missing. v4 calls this again so a
 * database that was stamped v3 without the columns repairs itself on startup
 * instead of failing later with "no such column: start_time".
 */
function ensureTimingColumns(db) {
  const columns = timetableColumns(db)
  if (!columns.includes('start_time')) {
    db.exec(
      `ALTER TABLE timetables ADD COLUMN start_time TEXT NOT NULL DEFAULT '09:05'
         CHECK (start_time GLOB '[0-2][0-9]:[0-5][0-9]'
           AND CAST(substr(start_time, 1, 2) AS INTEGER) * 60 + CAST(substr(start_time, 4, 2) AS INTEGER) BETWEEN 300 AND 840)`
    )
  }
  if (!columns.includes('period_minutes')) {
    db.exec(
      'ALTER TABLE timetables ADD COLUMN period_minutes INTEGER NOT NULL DEFAULT 55 CHECK (period_minutes BETWEEN 30 AND 120)'
    )
  }
  if (!columns.includes('lunch_minutes')) {
    db.exec(
      'ALTER TABLE timetables ADD COLUMN lunch_minutes INTEGER NOT NULL DEFAULT 55 CHECK (lunch_minutes BETWEEN 15 AND 120)'
    )
  }
}

/**
 * v1 — round-2 rules.
 *   batch TEXT ('B1'/'B2') -> batch_no INTEGER (1/2, NULL = whole section)
 *   + slots.merge_group for merged lectures
 * Rebuilds the table (SQLite cannot drop a column in place) and keeps every
 * row, index and foreign key.
 */
export const MIGRATIONS = [
  {
    version: 1,
    name: 'merge groups and derived batch numbers',
    up(db) {
      db.exec(SLOTS_TABLE_V1)
      db.exec(`
        INSERT INTO slots_v1
          (id, section_id, day, start_period, span, kind, subject_id, batch_no,
           elective_group, venue_id, label, merge_group)
        SELECT id, section_id, day, start_period, span, kind, subject_id,
               CASE
                 WHEN batch IS NULL OR TRIM(batch) = '' THEN NULL
                 WHEN TRIM(batch) GLOB '*[0-9]' THEN CAST(SUBSTR(TRIM(batch), -1) AS INTEGER)
                 ELSE NULL
               END,
               elective_group, venue_id, label, NULL
        FROM slots
      `)
      db.exec('DROP TABLE slots')
      db.exec('ALTER TABLE slots_v1 RENAME TO slots')
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_slots_day_period  ON slots (day, start_period);
        CREATE INDEX IF NOT EXISTS idx_slots_section     ON slots (section_id);
        CREATE INDEX IF NOT EXISTS idx_slots_venue       ON slots (venue_id);
        CREATE INDEX IF NOT EXISTS idx_slots_merge_group ON slots (merge_group);
      `)
    }
  },
  {
    version: 2,
    name: 'availability requests and constraint override',
    up(db) {
      const columns = db
        .prepare('PRAGMA table_info(slots)')
        .all()
        .map((column) => column.name)
      if (!columns.includes('constraint_override')) {
        db.exec(
          'ALTER TABLE slots ADD COLUMN constraint_override INTEGER NOT NULL DEFAULT 0'
        )
      }
      db.exec(AVAILABILITY_SQL)
    }
  },
  {
    version: 3,
    name: 'per-timetable lecture timings',
    up(db) {
      // Existing timetables get the old values (09:05 / 55 / 55) so they look
      // exactly as before. Slots, availability rows and the periods table stay
      // untouched: everything is stored by period NUMBER (1 to 8).
      //
      // The clock times in the legacy periods table are NOT read anywhere after
      // this migration; the app computes times per timetable with
      // src/shared/timing.js.
      //
      // Note: duplicateTimetable() copies the timing fields to the copy.
      ensureTimingColumns(db)
    }
  },
  {
    version: 4,
    name: 'configurable period count (5 to 8) and timing column repair',
    up(db) {
      // Repair a database that reached v3 without the timing columns, then add
      // the period count. Old timetables keep all 8 periods.
      ensureTimingColumns(db)
      const columns = timetableColumns(db)
      if (!columns.includes('period_count')) {
        db.exec(
          'ALTER TABLE timetables ADD COLUMN period_count INTEGER NOT NULL DEFAULT 8 CHECK (period_count BETWEEN 5 AND 8)'
        )
      }
    }
  }
]

export function schemaVersion(db) {
  return Number(db.pragma('user_version', { simple: true })) || 0
}

/** timetable.db -> timetable.backup-v1-2026-10-26T10-20-00-000Z.db (same folder). */
export function backupPathFor(dbFile, version, now = new Date()) {
  const folder = dirname(dbFile)
  const stem = basename(dbFile, extname(dbFile))
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  return join(folder, `${stem}.backup-v${version}-${stamp}.db`)
}

/**
 * Applies every pending migration. Returns { version, applied, backups }.
 * `dbFile` is only needed for the backup; in-memory databases skip the copy.
 */
export function migrate(db, { dbFile = null, backup = true } = {}) {
  const startingVersion = schemaVersion(db)
  const applied = []
  const backups = []

  if (startingVersion >= LATEST_VERSION) {
    return { version: startingVersion, applied, backups }
  }

  for (const migration of MIGRATIONS) {
    if (migration.version <= startingVersion) continue

    if (backup && dbFile) {
      const path = backupPathFor(dbFile, migration.version)
      // VACUUM INTO writes a consistent snapshot, WAL included, in one step.
      db.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`)
      backups.push(path)
    }

    // A table rebuild needs foreign keys off; the pragma cannot change inside
    // a transaction, so it happens around the migration.
    const hadForeignKeys = Boolean(db.pragma('foreign_keys', { simple: true }))
    if (hadForeignKeys) db.pragma('foreign_keys = OFF')
    try {
      db.transaction(() => {
        migration.up(db)
        db.pragma(`user_version = ${migration.version}`)
      })()
    } finally {
      if (hadForeignKeys) db.pragma('foreign_keys = ON')
    }

    const broken = db.pragma('foreign_key_check')
    if (broken.length) {
      throw new Error(
        `Migration ${migration.version} left ${broken.length} broken foreign key reference(s).`
      )
    }
    applied.push(migration.version)
  }

  return { version: schemaVersion(db), applied, backups }
}
