PRAGMA foreign_keys = ON;

-- ---------- Master data (typed once, reused everywhere) ----------
CREATE TABLE IF NOT EXISTS teachers (
  id    INTEGER PRIMARY KEY,
  code  TEXT NOT NULL UNIQUE,          -- KN, PAG, ATS
  name  TEXT NOT NULL                  -- Ms. Kanchan
);

CREATE TABLE IF NOT EXISTS subjects (
  id    INTEGER PRIMARY KEY,
  code  TEXT NOT NULL UNIQUE,          -- store normalized: BCS501 (PDF mixes "BCS-501" / "BCS501")
  name  TEXT NOT NULL                  -- Database Management System
);

CREATE TABLE IF NOT EXISTS venues (
  id    INTEGER PRIMARY KEY,
  code  TEXT NOT NULL UNIQUE,          -- B-321
  name  TEXT,
  kind  TEXT NOT NULL DEFAULT 'classroom' CHECK (kind IN ('classroom','lab'))
);

-- LEGACY period grid. Slots and availability are stored by period NUMBER (1-8)
-- and lunch stays between P4 and P5. Since v3 the clock times below are NOT
-- read anywhere: each timetable owns start_time / period_minutes / lunch_minutes
-- and the app computes the times with shared/timing.js. Kept only so old
-- databases and the slots.start_period foreign key keep working.
CREATE TABLE IF NOT EXISTS periods (
  no          INTEGER PRIMARY KEY,
  start_time  TEXT NOT NULL,
  end_time    TEXT NOT NULL
);

INSERT OR IGNORE INTO periods (no, start_time, end_time) VALUES
  (1,'09:05','10:00'), (2,'10:00','10:55'), (3,'10:55','11:50'), (4,'11:50','12:45'),
  (5,'13:40','14:35'), (6,'14:35','15:30'), (7,'15:30','16:25'), (8,'16:25','17:20');

-- ---------- One timetable per semester term ----------
CREATE TABLE IF NOT EXISTS timetables (
  id              INTEGER PRIMARY KEY,
  title           TEXT NOT NULL,       -- Students Timetable 2026-27 (Odd Semester)
  effective_from  TEXT,                -- w.e.f. 2026-07-14
  coordinator     TEXT,                -- Ms. Kanchan
  convener        TEXT,                -- Dr. Lalit Mohan Trivedi
  -- Per-timetable lecture timings (v3) and period count 5-8 (v4). Defaults keep old timetables unchanged.
  start_time      TEXT NOT NULL DEFAULT '09:05'
    CHECK (start_time GLOB '[0-2][0-9]:[0-5][0-9]'
      AND CAST(substr(start_time, 1, 2) AS INTEGER) * 60 + CAST(substr(start_time, 4, 2) AS INTEGER) BETWEEN 300 AND 840),
  period_minutes  INTEGER NOT NULL DEFAULT 55 CHECK (period_minutes BETWEEN 30 AND 120),
  lunch_minutes   INTEGER NOT NULL DEFAULT 55 CHECK (lunch_minutes BETWEEN 15 AND 120),
  period_count    INTEGER NOT NULL DEFAULT 8 CHECK (period_count BETWEEN 5 AND 8),
  -- Publish identity (v5): "YYYY-YYYY", NULL until the user confirms it.
  academic_year   TEXT,
  -- Semester type (v8): ODD (semesters 1,3,5,7) or EVEN (2,4,6,8).
  semester_type   TEXT CHECK (semester_type IN ('ODD','EVEN'))
);

CREATE TABLE IF NOT EXISTS sections (
  id                INTEGER PRIMARY KEY,
  timetable_id      INTEGER NOT NULL REFERENCES timetables(id) ON DELETE CASCADE,
  semester          INTEGER NOT NULL,  -- 5
  name              TEXT NOT NULL,     -- B
  class_oc          TEXT,              -- Ms. Prachi Gupta
  counselors        TEXT,              -- comma separated
  default_venue_id  INTEGER REFERENCES venues(id),   -- B-321: pre-fills new cells
  -- Publish identity (v5): NULL until the user fills them in. Sections stay
  -- UNIQUE(timetable_id, semester, name); two timetables can still produce
  -- the same publish schedule key, which publishValidation reports.
  course            TEXT,
  branch            TEXT,
  UNIQUE (timetable_id, semester, name)
);

-- "Section B studies BCS501 with KN" -> auto-fills cells and generates the legend table at the bottom of the PDF.
CREATE TABLE IF NOT EXISTS allocations (
  id          INTEGER PRIMARY KEY,
  section_id  INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  subject_id  INTEGER NOT NULL REFERENCES subjects(id),
  UNIQUE (section_id, subject_id)
);
CREATE TABLE IF NOT EXISTS allocation_teachers (   -- many: BCS554 has VB / VBR
  allocation_id  INTEGER NOT NULL REFERENCES allocations(id) ON DELETE CASCADE,
  teacher_id     INTEGER NOT NULL REFERENCES teachers(id),
  PRIMARY KEY (allocation_id, teacher_id)
);

-- ---------- The master timetable: the ONLY source of truth ----------
CREATE TABLE IF NOT EXISTS slots (
  id              INTEGER PRIMARY KEY,
  section_id      INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  day             INTEGER NOT NULL CHECK (day BETWEEN 1 AND 6),        -- 1=Mon ... 6=Sat
  start_period    INTEGER NOT NULL REFERENCES periods(no),
  span            INTEGER NOT NULL DEFAULT 1 CHECK (span BETWEEN 1 AND 4),  -- labs usually 2
  kind            TEXT NOT NULL CHECK (kind IN ('L','T','P','ACTIVITY')),   -- lecture, tutorial, practical
  subject_id      INTEGER REFERENCES subjects(id),
  batch_no        INTEGER CHECK (batch_no IS NULL OR batch_no IN (1, 2)),   -- NULL = whole section; label derived from the section (B -> B1/B2)
  elective_group  TEXT,                -- same value = parallel electives (MNPM501 || HTCS501)
  venue_id        INTEGER REFERENCES venues(id),
  label           TEXT,                -- for ACTIVITY: 'SUPER - 30', 'Sports'
  merge_group     TEXT,                -- same value = one merged lecture across several sections
  constraint_override INTEGER NOT NULL DEFAULT 0,  -- 1 = saved after ignoring a requested unavailability
  CHECK (kind = 'ACTIVITY' OR subject_id IS NOT NULL),
  CHECK (start_period + span - 1 <= 8)
);

-- Many teachers per slot (VB/RUG) and lab instructors who differ from the legend (DUA, ROS).
CREATE TABLE IF NOT EXISTS slot_teachers (
  slot_id     INTEGER NOT NULL REFERENCES slots(id) ON DELETE CASCADE,
  teacher_id  INTEGER NOT NULL REFERENCES teachers(id),
  PRIMARY KEY (slot_id, teacher_id)
);

CREATE INDEX IF NOT EXISTS idx_slots_day_period   ON slots (day, start_period);
CREATE INDEX IF NOT EXISTS idx_slots_section      ON slots (section_id);
CREATE INDEX IF NOT EXISTS idx_slots_venue        ON slots (venue_id);
CREATE INDEX IF NOT EXISTS idx_slots_merge_group  ON slots (merge_group);

-- ---------- Availability requests (one row per blocked cell) ----------
-- 'cannot' is hard (not available, the editor can override it explicitly),
-- 'avoid' is soft (prefers not, never blocks). target_id is polymorphic, so
-- the triggers below clean it up when a teacher/venue/section is deleted.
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

-- ---------- Publish (v5 identity, v6 environments): app settings, publications, identity lock ----------
CREATE TABLE IF NOT EXISTS app_settings (
  key    TEXT PRIMARY KEY,
  value  TEXT
);

-- One row per schedule key and environment (v6). The same schedule can be
-- published to test and production independently. section_id and teacher_id
-- use ON DELETE SET NULL, never CASCADE, so a removed section or teacher stays
-- detectable as "removed from draft". timetable_id CASCADE only matters for
-- unpublished timetables; deleting a production-published timetable is blocked
-- below.
CREATE TABLE IF NOT EXISTS publications (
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

-- Identity lock (v6): identity fields become read-only only when a timetable
-- has a PRODUCTION publication with status 'published'. Test publications never
-- lock identity. Each trigger fires only when a value really changes (IS NOT)
-- and never blocks DELETE of sections or teachers.
CREATE TRIGGER IF NOT EXISTS trg_timetables_identity_lock
BEFORE UPDATE OF academic_year, semester_type ON timetables
WHEN (NEW.academic_year IS NOT OLD.academic_year OR NEW.semester_type IS NOT OLD.semester_type)
  AND EXISTS (SELECT 1 FROM publications WHERE timetable_id = OLD.id AND status = 'published' AND environment = 'production')
BEGIN
  SELECT RAISE(ABORT, 'Academic year and semester type are locked because this timetable is published in production. Unpublish it first.');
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