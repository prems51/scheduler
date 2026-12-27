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

export const LATEST_VERSION = 8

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

/**
 * Publish preparation tables, indexes and identity-lock triggers (v5).
 * schema.sql carries the same final shape for fresh installs.
 */
export const PUBLISH_SQL = `
CREATE TABLE IF NOT EXISTS app_settings (
  key    TEXT PRIMARY KEY,
  value  TEXT
);

CREATE TABLE IF NOT EXISTS publications (
  id              INTEGER PRIMARY KEY,
  timetable_id    INTEGER NOT NULL REFERENCES timetables(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('section','teacher')),
  schedule_key    TEXT NOT NULL UNIQUE,
  section_id      INTEGER REFERENCES sections(id) ON DELETE SET NULL,
  teacher_id      INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft','pending','published','failed')),
  content_hash    TEXT,
  revision        INTEGER NOT NULL DEFAULT 0,
  published_at    TEXT,
  last_attempt_at TEXT,
  last_error      TEXT
);

CREATE TABLE IF NOT EXISTS publish_log (
  id            INTEGER PRIMARY KEY,
  at            TEXT NOT NULL DEFAULT (datetime('now')),
  action        TEXT NOT NULL,
  schedule_key  TEXT,
  result        TEXT,
  detail        TEXT
);

CREATE INDEX IF NOT EXISTS idx_publications_timetable ON publications (timetable_id);
CREATE INDEX IF NOT EXISTS idx_publications_section   ON publications (section_id);
CREATE INDEX IF NOT EXISTS idx_publications_teacher   ON publications (teacher_id);

CREATE TRIGGER IF NOT EXISTS trg_timetables_identity_lock
BEFORE UPDATE OF academic_year ON timetables
WHEN NEW.academic_year IS NOT OLD.academic_year
  AND EXISTS (SELECT 1 FROM publications WHERE timetable_id = OLD.id AND status = 'published')
BEGIN
  SELECT RAISE(ABORT, 'Academic year is locked because this timetable is published. Unpublish it first.');
END;

CREATE TRIGGER IF NOT EXISTS trg_sections_identity_lock
BEFORE UPDATE OF course, branch, name, semester ON sections
WHEN (NEW.course IS NOT OLD.course
      OR NEW.branch IS NOT OLD.branch
      OR NEW.name IS NOT OLD.name
      OR NEW.semester IS NOT OLD.semester)
  AND EXISTS (SELECT 1 FROM publications WHERE timetable_id = OLD.timetable_id AND status = 'published')
BEGIN
  SELECT RAISE(ABORT, 'Section identity (course, branch, name, semester) is locked because this timetable is published. Unpublish it first.');
END;

CREATE TRIGGER IF NOT EXISTS trg_app_settings_identity_insert
BEFORE INSERT ON app_settings
WHEN NEW.key IN ('college_code', 'college_name')
  AND EXISTS (SELECT 1 FROM publications WHERE status = 'published')
BEGIN
  SELECT RAISE(ABORT, 'College code and name are locked because a timetable is published. Unpublish it first.');
END;

CREATE TRIGGER IF NOT EXISTS trg_app_settings_identity_update
BEFORE UPDATE OF key, value ON app_settings
WHEN OLD.key IN ('college_code', 'college_name')
  AND (NEW.key IS NOT OLD.key OR NEW.value IS NOT OLD.value)
  AND EXISTS (SELECT 1 FROM publications WHERE status = 'published')
BEGIN
  SELECT RAISE(ABORT, 'College code and name are locked because a timetable is published. Unpublish it first.');
END;

CREATE TRIGGER IF NOT EXISTS trg_app_settings_identity_delete
BEFORE DELETE ON app_settings
WHEN OLD.key IN ('college_code', 'college_name')
  AND EXISTS (SELECT 1 FROM publications WHERE status = 'published')
BEGIN
  SELECT RAISE(ABORT, 'College code and name are locked because a timetable is published. Unpublish it first.');
END;

CREATE TRIGGER IF NOT EXISTS trg_timetables_published_delete
BEFORE DELETE ON timetables
WHEN EXISTS (SELECT 1 FROM publications WHERE timetable_id = OLD.id AND status = 'published')
BEGIN
  SELECT RAISE(ABORT, 'This timetable is published. Unpublish it first.');
END;
`

/**
 * v6 — publish environments. Rebuilds publications so UNIQUE(environment,
 * schedule_key) replaces UNIQUE(schedule_key), and recreates the identity-lock
 * triggers so only PRODUCTION publications lock identity. schema.sql carries
 * the same final shape for fresh installs.
 */
const PUBLICATIONS_TABLE_V6 = `
CREATE TABLE publications_v6 (
  id              INTEGER PRIMARY KEY,
  timetable_id    INTEGER NOT NULL REFERENCES timetables(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('section','teacher')),
  environment     TEXT NOT NULL DEFAULT 'test'
                    CHECK (environment IN ('test','production')),
  schedule_key    TEXT NOT NULL,
  section_id      INTEGER REFERENCES sections(id) ON DELETE SET NULL,
  teacher_id      INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft','pending','published','failed')),
  content_hash    TEXT,
  revision        INTEGER NOT NULL DEFAULT 0,
  published_at    TEXT,
  last_attempt_at TEXT,
  last_error      TEXT,
  UNIQUE (environment, schedule_key)
)`

const PUBLISH_TRIGGERS_V6 = `
CREATE TRIGGER IF NOT EXISTS trg_timetables_identity_lock
BEFORE UPDATE OF academic_year ON timetables
WHEN NEW.academic_year IS NOT OLD.academic_year
  AND EXISTS (SELECT 1 FROM publications WHERE timetable_id = OLD.id AND status = 'published' AND environment = 'production')
BEGIN
  SELECT RAISE(ABORT, 'Academic year is locked because this timetable is published in production. Unpublish it first.');
END;

CREATE TRIGGER IF NOT EXISTS trg_sections_identity_lock
BEFORE UPDATE OF course, branch, name, semester ON sections
WHEN (NEW.course IS NOT OLD.course
      OR NEW.branch IS NOT OLD.branch
      OR NEW.name IS NOT OLD.name
      OR NEW.semester IS NOT OLD.semester)
  AND EXISTS (SELECT 1 FROM publications WHERE timetable_id = OLD.timetable_id AND status = 'published' AND environment = 'production')
BEGIN
  SELECT RAISE(ABORT, 'Section identity (course, branch, name, semester) is locked because this timetable is published in production. Unpublish it first.');
END;

CREATE TRIGGER IF NOT EXISTS trg_app_settings_identity_insert
BEFORE INSERT ON app_settings
WHEN NEW.key IN ('college_code', 'college_name')
  AND EXISTS (SELECT 1 FROM publications WHERE status = 'published' AND environment = 'production')
BEGIN
  SELECT RAISE(ABORT, 'College code and name are locked because a timetable is published in production. Unpublish it first.');
END;

CREATE TRIGGER IF NOT EXISTS trg_app_settings_identity_update
BEFORE UPDATE OF key, value ON app_settings
WHEN OLD.key IN ('college_code', 'college_name')
  AND (NEW.key IS NOT OLD.key OR NEW.value IS NOT OLD.value)
  AND EXISTS (SELECT 1 FROM publications WHERE status = 'published' AND environment = 'production')
BEGIN
  SELECT RAISE(ABORT, 'College code and name are locked because a timetable is published in production. Unpublish it first.');
END;

CREATE TRIGGER IF NOT EXISTS trg_app_settings_identity_delete
BEFORE DELETE ON app_settings
WHEN OLD.key IN ('college_code', 'college_name')
  AND EXISTS (SELECT 1 FROM publications WHERE status = 'published' AND environment = 'production')
BEGIN
  SELECT RAISE(ABORT, 'College code and name are locked because a timetable is published in production. Unpublish it first.');
END;

CREATE TRIGGER IF NOT EXISTS trg_timetables_published_delete
BEFORE DELETE ON timetables
WHEN EXISTS (SELECT 1 FROM publications WHERE timetable_id = OLD.id AND status = 'published' AND environment = 'production')
BEGIN
  SELECT RAISE(ABORT, 'This timetable is published in production. Unpublish it first.');
END;
`

function timetableColumns(db) {
  return db
    .prepare('PRAGMA table_info(timetables)')
    .all()
    .map((column) => column.name)
}

function sectionColumns(db) {
  return db
    .prepare('PRAGMA table_info(sections)')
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
  },
  {
    version: 5,
    name: 'publish identity, publications, publish log and identity lock',
    up(db) {
      // Additive only: existing rows keep NULLs in the new identity columns.
      db.exec('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT)')

      if (!timetableColumns(db).includes('academic_year')) {
        db.exec('ALTER TABLE timetables ADD COLUMN academic_year TEXT')
      }
      const sectionCols = sectionColumns(db)
      if (!sectionCols.includes('course')) {
        db.exec('ALTER TABLE sections ADD COLUMN course TEXT')
      }
      if (!sectionCols.includes('branch')) {
        db.exec('ALTER TABLE sections ADD COLUMN branch TEXT')
      }
      db.exec(PUBLISH_SQL)
    }
  },
  {
    version: 6,
    name: 'publish environments (test and production) and production-only identity lock',
    up(db) {
      // Drop the v5 triggers before rebuilding publications; they are recreated
      // below with the production-only condition.
      db.exec(`
        DROP TRIGGER IF EXISTS trg_timetables_identity_lock;
        DROP TRIGGER IF EXISTS trg_sections_identity_lock;
        DROP TRIGGER IF EXISTS trg_app_settings_identity_insert;
        DROP TRIGGER IF EXISTS trg_app_settings_identity_update;
        DROP TRIGGER IF EXISTS trg_app_settings_identity_delete;
        DROP TRIGGER IF EXISTS trg_timetables_published_delete;
      `)

      const pubCols = db
        .prepare('PRAGMA table_info(publications)')
        .all()
        .map((column) => column.name)
      if (!pubCols.includes('environment')) {
        db.exec(PUBLICATIONS_TABLE_V6)
        db.exec(`
          INSERT INTO publications_v6
            (id, timetable_id, kind, environment, schedule_key, section_id, teacher_id,
             status, content_hash, revision, published_at, last_attempt_at, last_error)
          SELECT id, timetable_id, kind, 'test', schedule_key, section_id, teacher_id,
                 status, content_hash, revision, published_at, last_attempt_at, last_error
          FROM publications
        `)
        db.exec('DROP TABLE publications')
        db.exec('ALTER TABLE publications_v6 RENAME TO publications')
      }

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_publications_timetable ON publications (timetable_id);
        CREATE INDEX IF NOT EXISTS idx_publications_section   ON publications (section_id);
        CREATE INDEX IF NOT EXISTS idx_publications_teacher   ON publications (teacher_id);
      `)
      db.exec(PUBLISH_TRIGGERS_V6)
    }
  },
  {
    version: 7,
    name: 'repair publish_log columns',
    up(db) {
      // Some databases already hold a publish_log table from an earlier shape
      // without every column the log writer uses (for example no `action`).
      // Rebuild it to the final shape and keep the rows that fit by name.
      const table = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'publish_log'")
        .get()
      if (!table) {
        db.exec(`
          CREATE TABLE publish_log (
            id            INTEGER PRIMARY KEY,
            at            TEXT NOT NULL DEFAULT (datetime('now')),
            action        TEXT NOT NULL,
            schedule_key  TEXT,
            result        TEXT,
            detail        TEXT
          )
        `)
        return
      }

      const columns = db
        .prepare('PRAGMA table_info(publish_log)')
        .all()
        .map((column) => column.name)
      const required = ['id', 'at', 'action', 'schedule_key', 'result', 'detail']
      if (required.every((name) => columns.includes(name))) return

      const pick = (...names) => names.find((name) => columns.includes(name))
      const idExpr = columns.includes('id') ? 'id' : 'rowid'
      const atCol = pick('at', 'created_at', 'timestamp', 'logged_at')
      const actionCol = pick('action', 'op', 'kind')
      const keyCol = pick('schedule_key', 'key')
      const resultCol = pick('result', 'status')
      const detailCol = pick('detail', 'message', 'error')
      const atExpr = atCol ? `COALESCE(${atCol}, datetime('now'))` : "datetime('now')"
      const actionExpr = actionCol ? `COALESCE(CAST(${actionCol} AS TEXT), 'legacy')` : "'legacy'"
      const keyExpr = keyCol ? keyCol : 'NULL'
      const resultExpr = resultCol ? resultCol : 'NULL'
      const detailExpr = detailCol ? detailCol : 'NULL'

      db.exec(`
        CREATE TABLE publish_log_v7 (
          id            INTEGER PRIMARY KEY,
          at            TEXT NOT NULL DEFAULT (datetime('now')),
          action        TEXT NOT NULL,
          schedule_key  TEXT,
          result        TEXT,
          detail        TEXT
        )
      `)
      db.exec(`
        INSERT INTO publish_log_v7 (id, at, action, schedule_key, result, detail)
        SELECT ${idExpr}, ${atExpr}, ${actionExpr}, ${keyExpr}, ${resultExpr}, ${detailExpr}
        FROM publish_log
      `)
      db.exec('DROP TABLE publish_log')
      db.exec('ALTER TABLE publish_log_v7 RENAME TO publish_log')
    }
  },
  {
    version: 8,
    name: 'timetable semester type (odd/even) for teacher schedule keys',
    up(db) {
      const columns = timetableColumns(db)
      if (!columns.includes('semester_type')) {
        db.exec(
          "ALTER TABLE timetables ADD COLUMN semester_type TEXT CHECK (semester_type IN ('ODD','EVEN'))"
        )
      }
      // Recreate the academic-year lock so semester_type locks too.
      db.exec('DROP TRIGGER IF EXISTS trg_timetables_identity_lock;')
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS trg_timetables_identity_lock
        BEFORE UPDATE OF academic_year, semester_type ON timetables
        WHEN (NEW.academic_year IS NOT OLD.academic_year OR NEW.semester_type IS NOT OLD.semester_type)
          AND EXISTS (SELECT 1 FROM publications WHERE timetable_id = OLD.id AND status = 'published' AND environment = 'production')
        BEGIN
          SELECT RAISE(ABORT, 'Academic year and semester type are locked because this timetable is published in production. Unpublish it first.');
        END;
      `)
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
