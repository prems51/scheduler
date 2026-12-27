// identityApi.js — data layer for publish identity (college settings, identity
// status, autocomplete, bulk course/branch, hygiene and publish-readiness).
// No Electron imports: the tests and the IPC layer drive the same functions.

import {
  FORBIDDEN_CHARACTER,
  getIdentityStatus,
  hasForbiddenCharacter,
  normalizeCode,
  validateAcademicYear
} from '../../desktop-shared/publishIdentity.js'
import { buildHygieneReport } from '../../desktop-shared/publishHygiene.js'
import { validatePublishReadiness } from '../../desktop-shared/publishValidation.js'
import { fail, optionalText, requireId } from './validators.js'

export const COLLEGE_CODE_KEY = 'college_code'
export const COLLEGE_NAME_KEY = 'college_name'

function parseIdList(value) {
  return String(value ?? '')
    .split(',')
    .filter(Boolean)
    .map(Number)
}

export function isTimetablePublished(db, timetableId) {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM publications
         WHERE timetable_id = ? AND status = 'published' AND environment = 'production' LIMIT 1`
      )
      .get(Number(timetableId))
  )
}

export function publishedTimetables(db) {
  return db
    .prepare(
      `SELECT DISTINCT t.id, t.title
       FROM timetables t
       JOIN publications p ON p.timetable_id = t.id
       WHERE p.status = 'published' AND p.environment = 'production'
       ORDER BY t.id`
    )
    .all()
}

export function anyPublishedTimetable(db) {
  return publishedTimetables(db).length > 0
}

/** Human labels of every section in a timetable (used in lock messages). */
export function sectionLabelsOfTimetable(db, timetableId) {
  return db
    .prepare(
      'SELECT semester, name FROM sections WHERE timetable_id = ? ORDER BY semester, name'
    )
    .all(Number(timetableId))
    .map((row) => `Sem ${row.semester}-${row.name}`)
}

function requireTimetable(db, timetableId) {
  const id = requireId(timetableId, 'Timetable')
  const row = db.prepare('SELECT * FROM timetables WHERE id = ?').get(id)
  if (!row) fail('That timetable no longer exists.')
  return row
}

function readSettings(db) {
  const rows = db
    .prepare('SELECT key, value FROM app_settings WHERE key IN (?, ?)')
    .all(COLLEGE_CODE_KEY, COLLEGE_NAME_KEY)
  const map = new Map(rows.map((row) => [row.key, row.value ?? null]))
  return {
    college_code: map.get(COLLEGE_CODE_KEY) ?? null,
    college_name: map.get(COLLEGE_NAME_KEY) ?? null
  }
}

/** settings:get-college */
export function getCollegeSettings(db) {
  const settings = readSettings(db)
  return {
    ...settings,
    locked: anyPublishedTimetable(db),
    locked_timetables: publishedTimetables(db).map((row) => row.title)
  }
}

function normalizeCollegeName(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ')
}

/** settings:save-college */
export function saveCollegeSettings(db, payload = {}) {
  const rawCode = optionalText(payload.college_code)
  const rawName = optionalText(payload.college_name)
  if (rawCode && hasForbiddenCharacter(rawCode)) {
    fail(`College code must not contain the "${FORBIDDEN_CHARACTER}" character.`)
  }
  if (rawName && hasForbiddenCharacter(rawName)) {
    fail(`College name must not contain the "${FORBIDDEN_CHARACTER}" character.`)
  }
  const next = {
    college_code: rawCode ? normalizeCode(rawCode) : null,
    college_name: rawName ? normalizeCollegeName(rawName) : null
  }
  const current = readSettings(db)
  const changed =
    current.college_code !== next.college_code || current.college_name !== next.college_name
  if (!changed) return getCollegeSettings(db)

  if (anyPublishedTimetable(db)) {
    fail(
      'College code and college name are locked because a timetable is published in production. Unpublish it first.'
    )
  }

  const upsert = db.prepare(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  )
  db.transaction(() => {
    upsert.run(COLLEGE_CODE_KEY, next.college_code)
    upsert.run(COLLEGE_NAME_KEY, next.college_name)
  })()
  return getCollegeSettings(db)
}

/** settings:delete-college — clears the saved college code and name. */
export function deleteCollegeSettings(db) {
  if (anyPublishedTimetable(db)) {
    fail(
      'College code and college name are locked because a timetable is published in production. Unpublish it first.'
    )
  }
  db.transaction(() => {
    db.prepare('DELETE FROM app_settings WHERE key IN (?, ?)').run(
      COLLEGE_CODE_KEY,
      COLLEGE_NAME_KEY
    )
  })()
  return getCollegeSettings(db)
}

/** identity:status — exactly what is missing for this timetable, per section. */
export function identityStatus(db, timetableId) {
  const timetable = requireTimetable(db, timetableId)
  const sections = db
    .prepare(
      `SELECT id, timetable_id, semester, name, course, branch
       FROM sections WHERE timetable_id = ? ORDER BY semester, name`
    )
    .all(timetable.id)
  const settings = readSettings(db)
  return getIdentityStatus({ timetable, sections, settings })
}

/** identity:options — existing course/branch values for autocomplete. */
export function identityOptions(db) {
  const distinct = (column) =>
    db
      .prepare(
        `SELECT DISTINCT ${column} AS value FROM sections
         WHERE ${column} IS NOT NULL AND TRIM(${column}) <> ''
         ORDER BY ${column} COLLATE NOCASE`
      )
      .all()
      .map((row) => row.value)
  return { courses: distinct('course'), branches: distinct('branch') }
}

/**
 * identity:set-course-branch-all — sets course/branch for every section of one
 * timetable. Blocked with the locked section names when the timetable is
 * published.
 */
export function setAllSectionsCourseBranch(db, timetableId, payload = {}) {
  const timetable = requireTimetable(db, timetableId)
  const rawCourse = optionalText(payload.course)
  const rawBranch = optionalText(payload.branch)
  if (rawCourse && hasForbiddenCharacter(rawCourse)) {
    fail(`Course must not contain the "${FORBIDDEN_CHARACTER}" character.`)
  }
  if (rawBranch && hasForbiddenCharacter(rawBranch)) {
    fail(`Branch must not contain the "${FORBIDDEN_CHARACTER}" character.`)
  }
  const course = rawCourse ? normalizeCode(rawCourse) : null
  const branch = rawBranch ? normalizeCode(rawBranch) : null

  if (isTimetablePublished(db, timetable.id)) {
    const labels = sectionLabelsOfTimetable(db, timetable.id)
    fail(
      `Identity is locked for ${labels.length ? labels.join(', ') : `"${timetable.title}"`} because this timetable is published in production. Unpublish it first.`
    )
  }

  const result = db
    .prepare('UPDATE sections SET course = ?, branch = ? WHERE timetable_id = ?')
    .run(course, branch, timetable.id)
  return { updated: Number(result.changes), course, branch }
}

function timetableRowWithTiming(db, timetableId) {
  return db
    .prepare(
      `SELECT id, title, effective_from, coordinator, convener, academic_year,
              semester_type, start_time, period_minutes, lunch_minutes, period_count
       FROM timetables WHERE id = ?`
    )
    .get(timetableId)
}

/** Builds the plain object validatePublishReadiness() expects. */
export function buildPublishSnapshot(db, timetableId) {
  const timetable = timetableRowWithTiming(db, requireId(timetableId, 'Timetable'))
  if (!timetable) fail('That timetable no longer exists.')

  const sections = db
    .prepare(
      `SELECT id, timetable_id, semester, name, class_oc, counselors, course, branch
       FROM sections WHERE timetable_id = ? ORDER BY semester, name`
    )
    .all(timetable.id)

  const slots = db
    .prepare(
      `SELECT s.id, s.section_id, s.day, s.start_period, s.span, s.kind, s.subject_id,
              s.batch_no, s.elective_group, s.venue_id, s.label, s.merge_group,
              s.constraint_override,
              (SELECT GROUP_CONCAT(st.teacher_id) FROM slot_teachers st WHERE st.slot_id = s.id) AS teacher_ids
       FROM slots s
       JOIN sections sec ON sec.id = s.section_id
       WHERE sec.timetable_id = ?
       ORDER BY s.day, s.start_period, s.id`
    )
    .all(timetable.id)
    .map((row) => ({ ...row, teacher_ids: parseIdList(row.teacher_ids) }))

  const teachers = db.prepare('SELECT id, code, name FROM teachers ORDER BY code').all()
  const subjects = db.prepare('SELECT id, code, name FROM subjects ORDER BY code').all()
  const venues = db.prepare('SELECT id, code, name, kind FROM venues ORDER BY code').all()

  const otherTimetables = db
    .prepare(
      `SELECT id, title, academic_year, semester_type FROM timetables WHERE id != ? ORDER BY id`
    )
    .all(timetable.id)
    .map((other) => ({
      ...other,
      sections: db
        .prepare(
          `SELECT id, timetable_id, semester, name, class_oc, counselors, course, branch
           FROM sections WHERE timetable_id = ? ORDER BY semester, name`
        )
        .all(other.id)
    }))

  return {
    timetable,
    settings: readSettings(db),
    sections,
    slots,
    teachers,
    subjects,
    venues,
    otherTimetables
  }
}

/** publish:validate — read-only readiness report; no UI yet. */
export function validatePublish(db, timetableId) {
  const snapshot = buildPublishSnapshot(db, timetableId)
  return {
    timetable_id: snapshot.timetable.id,
    issues: validatePublishReadiness(snapshot)
  }
}

/** identity:hygiene — report only; never rewrites or merges codes. */
export function hygieneReport(db) {
  const teachers = db.prepare('SELECT id, code FROM teachers ORDER BY id').all()
  const subjects = db.prepare('SELECT id, code FROM subjects ORDER BY id').all()
  const venues = db.prepare('SELECT id, code FROM venues ORDER BY id').all()
  return buildHygieneReport({ teachers, subjects, venues })
}

export { validateAcademicYear }
