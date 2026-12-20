-- The schema shipped before v3: availability exists, timetables has NO timing
-- columns. Used by tests/migration.test.js to prove a v2 database (or an old
-- backup restored from it) migrates to v3 without changing any slot rows.
PRAGMA foreign_keys = ON;

CREATE TABLE teachers (
  id    INTEGER PRIMARY KEY,
  code  TEXT NOT NULL UNIQUE,
  name  TEXT NOT NULL
);

CREATE TABLE subjects (
  id    INTEGER PRIMARY KEY,
  code  TEXT NOT NULL UNIQUE,
  name  TEXT NOT NULL
);

CREATE TABLE venues (
  id    INTEGER PRIMARY KEY,
  code  TEXT NOT NULL UNIQUE,
  name  TEXT,
  kind  TEXT NOT NULL DEFAULT 'classroom' CHECK (kind IN ('classroom','lab'))
);

CREATE TABLE periods (
  no          INTEGER PRIMARY KEY,
  start_time  TEXT NOT NULL,
  end_time    TEXT NOT NULL
);

INSERT INTO periods (no, start_time, end_time) VALUES
  (1,'09:05','10:00'), (2,'10:00','10:55'), (3,'10:55','11:50'), (4,'11:50','12:45'),
  (5,'13:40','14:35'), (6,'14:35','15:30'), (7,'15:30','16:25'), (8,'16:25','17:20');

CREATE TABLE timetables (
  id              INTEGER PRIMARY KEY,
  title           TEXT NOT NULL,
  effective_from  TEXT,
  coordinator     TEXT,
  convener        TEXT
);

CREATE TABLE sections (
  id                INTEGER PRIMARY KEY,
  timetable_id      INTEGER NOT NULL REFERENCES timetables(id) ON DELETE CASCADE,
  semester          INTEGER NOT NULL,
  name              TEXT NOT NULL,
  class_oc          TEXT,
  counselors        TEXT,
  default_venue_id  INTEGER REFERENCES venues(id),
  UNIQUE (timetable_id, semester, name)
);

CREATE TABLE allocations (
  id          INTEGER PRIMARY KEY,
  section_id  INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  subject_id  INTEGER NOT NULL REFERENCES subjects(id),
  UNIQUE (section_id, subject_id)
);

CREATE TABLE allocation_teachers (
  allocation_id  INTEGER NOT NULL REFERENCES allocations(id) ON DELETE CASCADE,
  teacher_id     INTEGER NOT NULL REFERENCES teachers(id),
  PRIMARY KEY (allocation_id, teacher_id)
);

CREATE TABLE slots (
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
  constraint_override INTEGER NOT NULL DEFAULT 0,
  CHECK (kind = 'ACTIVITY' OR subject_id IS NOT NULL),
  CHECK (start_period + span - 1 <= 8)
);

CREATE TABLE slot_teachers (
  slot_id     INTEGER NOT NULL REFERENCES slots(id) ON DELETE CASCADE,
  teacher_id  INTEGER NOT NULL REFERENCES teachers(id),
  PRIMARY KEY (slot_id, teacher_id)
);

CREATE INDEX idx_slots_day_period   ON slots (day, start_period);
CREATE INDEX idx_slots_section      ON slots (section_id);
CREATE INDEX idx_slots_venue        ON slots (venue_id);
CREATE INDEX idx_slots_merge_group  ON slots (merge_group);

CREATE TABLE availability (
  timetable_id INTEGER NOT NULL REFERENCES timetables(id) ON DELETE CASCADE,
  target_type  TEXT NOT NULL CHECK (target_type IN ('teacher','venue','section')),
  target_id    INTEGER NOT NULL,
  day          INTEGER NOT NULL CHECK (day BETWEEN 1 AND 6),
  period       INTEGER NOT NULL CHECK (period BETWEEN 1 AND 8),
  level        TEXT NOT NULL CHECK (level IN ('cannot','avoid')),
  PRIMARY KEY (timetable_id, target_type, target_id, day, period)
);

CREATE TABLE availability_notes (
  timetable_id INTEGER NOT NULL REFERENCES timetables(id) ON DELETE CASCADE,
  target_type  TEXT NOT NULL CHECK (target_type IN ('teacher','venue','section')),
  target_id    INTEGER NOT NULL,
  note         TEXT NOT NULL,
  PRIMARY KEY (timetable_id, target_type, target_id)
);

CREATE INDEX idx_availability_target ON availability (timetable_id, target_type, target_id);
CREATE INDEX idx_availability_cell   ON availability (timetable_id, day, period);
CREATE INDEX idx_availability_notes_target ON availability_notes (timetable_id, target_type, target_id);
