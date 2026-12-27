import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { makeSnapshot } from '../fixtures/publish-snapshot.js'

const schemaSql = readFileSync(
  fileURLToPath(new URL('../../schema.sql', import.meta.url)),
  'utf8'
)

/** Fresh schema.sql database seeded with the known Phase 2 snapshot fixture. */
export function createPublishDb() {
  const snapshot = makeSnapshot()
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  db.exec(schemaSql)

  const insert = (sql, ...params) =>
    Number(db.prepare(sql).run(...params).lastInsertRowid)

  const timetable = snapshot.timetable
  insert(
    `INSERT INTO timetables
       (id, title, effective_from, coordinator, convener, academic_year, semester_type,
        start_time, period_minutes, lunch_minutes, period_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    timetable.id,
    timetable.title,
    timetable.effective_from,
    timetable.coordinator,
    timetable.convener,
    timetable.academic_year,
    timetable.semester_type,
    timetable.start_time,
    timetable.period_minutes,
    timetable.lunch_minutes,
    timetable.period_count
  )

  db.prepare(
    `INSERT INTO app_settings (key, value) VALUES ('college_code', ?), ('college_name', ?)`
  ).run(snapshot.settings.college_code, snapshot.settings.college_name)

  for (const teacher of snapshot.teachers) {
    db.prepare('INSERT INTO teachers (id, code, name) VALUES (?, ?, ?)').run(
      teacher.id,
      teacher.code,
      teacher.name
    )
  }
  for (const subject of snapshot.subjects) {
    db.prepare('INSERT INTO subjects (id, code, name) VALUES (?, ?, ?)').run(
      subject.id,
      subject.code,
      subject.name
    )
  }
  for (const venue of snapshot.venues) {
    db.prepare('INSERT INTO venues (id, code, name, kind) VALUES (?, ?, ?, ?)').run(
      venue.id,
      venue.code,
      venue.name,
      venue.kind
    )
  }
  for (const section of snapshot.sections) {
    db.prepare(
      `INSERT INTO sections
         (id, timetable_id, semester, name, class_oc, counselors, course, branch)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      section.id,
      section.timetable_id,
      section.semester,
      section.name,
      section.class_oc,
      section.counselors,
      section.course,
      section.branch
    )
  }
  for (const slot of snapshot.slots) {
    db.prepare(
      `INSERT INTO slots
         (id, section_id, day, start_period, span, kind, subject_id, batch_no,
          elective_group, venue_id, label, merge_group, constraint_override)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      slot.id,
      slot.section_id,
      slot.day,
      slot.start_period,
      slot.span,
      slot.kind,
      slot.subject_id,
      slot.batch_no,
      slot.elective_group,
      slot.venue_id,
      slot.label,
      slot.merge_group,
      slot.constraint_override ?? 0
    )
    for (const teacherId of slot.teacher_ids ?? []) {
      db.prepare('INSERT INTO slot_teachers (slot_id, teacher_id) VALUES (?, ?)').run(
        slot.id,
        teacherId
      )
    }
  }

  return { db, timetableId: timetable.id, snapshot }
}

export { schemaSql }
