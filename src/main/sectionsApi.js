// sectionsApi.js — data layer for sections (list/save/delete). Every section
// INSERT/UPDATE goes through here, so course/branch normalization and the
// published-identity lock are enforced in one place. No Electron imports.

import {
  FORBIDDEN_CHARACTER,
  hasForbiddenCharacter,
  normalizeCode
} from '../../desktop-shared/publishIdentity.js'
import {
  isTimetablePublished,
  sectionLabelsOfTimetable
} from './identityApi.js'
import { fail, optionalId, optionalText, requireId, requireText } from './validators.js'

function normalizeSectionCode(value, label) {
  const raw = optionalText(value)
  if (!raw) return null
  if (hasForbiddenCharacter(raw)) {
    fail(`${label} must not contain the "${FORBIDDEN_CHARACTER}" character.`)
  }
  return normalizeCode(raw)
}

/** sections:list */
export function sectionsList(db, timetableId) {
  const id = requireId(timetableId, 'Timetable')
  return db
    .prepare(
      `SELECT s.id, s.timetable_id, s.semester, s.name, s.class_oc, s.counselors,
              s.default_venue_id, s.course, s.branch,
              v.code AS default_venue_code,
              EXISTS (SELECT 1 FROM publications p
                      WHERE p.timetable_id = s.timetable_id
                        AND p.status = 'published'
                        AND p.environment = 'production') AS identity_locked,
              (SELECT COUNT(*) FROM slots sl WHERE sl.section_id = s.id) AS slot_count,
              (SELECT COUNT(*) FROM allocations al WHERE al.section_id = s.id) AS allocation_count
       FROM sections s
       LEFT JOIN venues v ON v.id = s.default_venue_id
       WHERE s.timetable_id = ?
       ORDER BY s.semester, s.name`
    )
    .all(id)
}

/**
 * Low-level section INSERT used by sectionsSave() and duplicateTimetable().
 * Does not check the lock; callers own that rule.
 */
export function insertSectionRow(db, fields = {}) {
  const info = db
    .prepare(
      `INSERT INTO sections
         (timetable_id, semester, name, class_oc, counselors, default_venue_id, course, branch)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      fields.timetable_id,
      fields.semester,
      fields.name,
      fields.class_oc ?? null,
      fields.counselors ?? null,
      fields.default_venue_id ?? null,
      fields.course ?? null,
      fields.branch ?? null
    )
  return Number(info.lastInsertRowid)
}

/** sections:save */
export function sectionsSave(db, section = {}) {
  const timetableId = requireId(section.timetable_id, 'Timetable')
  const semester = Number(section.semester)
  if (!Number.isInteger(semester) || semester < 1 || semester > 8) {
    fail('Semester must be a whole number from 1 to 8.')
  }
  const name = requireText(section.name, 'Section name')
  const classOc = optionalText(section.class_oc)
  const counselors = optionalText(section.counselors)
  const defaultVenueId = optionalId(section.default_venue_id, 'Default venue')
  const course = normalizeSectionCode(section.course, 'Course')
  const branch = normalizeSectionCode(section.branch, 'Branch')

  if (!db.prepare('SELECT id FROM timetables WHERE id = ?').get(timetableId)) {
    fail('That timetable no longer exists.')
  }
  const duplicate = db
    .prepare(
      'SELECT id FROM sections WHERE timetable_id = ? AND semester = ? AND name = ? AND id != ?'
    )
    .get(timetableId, semester, name, Number(section.id) || -1)
  if (duplicate) fail(`Sem ${semester}-${name} already exists in this timetable.`)

  if (section.id) {
    const id = requireId(section.id, 'Section')
    const existing = db.prepare('SELECT * FROM sections WHERE id = ?').get(id)
    if (!existing) fail('That section no longer exists.')

    const identityChanged =
      Number(existing.timetable_id) !== timetableId ||
      Number(existing.semester) !== semester ||
      existing.name !== name ||
      (existing.course ?? null) !== course ||
      (existing.branch ?? null) !== branch
    if (identityChanged && isTimetablePublished(db, existing.timetable_id)) {
      const labels = sectionLabelsOfTimetable(db, existing.timetable_id)
      fail(
        `Identity is locked for ${labels.length ? labels.join(', ') : `Sem ${existing.semester}-${existing.name}`} because this timetable is published in production. Unpublish it first.`
      )
    }

    const result = db
      .prepare(
        `UPDATE sections
         SET timetable_id = ?, semester = ?, name = ?, class_oc = ?, counselors = ?,
             default_venue_id = ?, course = ?, branch = ?
         WHERE id = ?`
      )
      .run(timetableId, semester, name, classOc, counselors, defaultVenueId, course, branch, id)
    if (!result.changes) fail('That section no longer exists.')
    return db.prepare('SELECT * FROM sections WHERE id = ?').get(id)
  }

  const id = insertSectionRow(db, {
    timetable_id: timetableId,
    semester,
    name,
    class_oc: classOc,
    counselors,
    default_venue_id: defaultVenueId,
    course,
    branch
  })
  return db.prepare('SELECT * FROM sections WHERE id = ?').get(id)
}

/** sections:delete — allowed even when published (publication.section_id -> NULL). */
export function sectionsDelete(db, sectionId) {
  const id = requireId(sectionId, 'Section')
  if (!db.prepare('SELECT id FROM sections WHERE id = ?').get(id)) {
    fail('That section no longer exists.')
  }
  db.prepare('DELETE FROM sections WHERE id = ?').run(id)
  return { id }
}
