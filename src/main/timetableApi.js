// timetableApi.js — logic behind the timetables:* IPC channels, without
// Electron so tests can drive the same code path as the renderer.
// Every timetables INSERT/UPDATE/DELETE goes through here.

import {
  DEFAULT_TIMING,
  timingFromTimetable,
  validateTiming
} from '../shared/timing.js'
import { withComputedTiming } from './timetableTiming.js'
import {
  isTimetablePublished,
  sectionLabelsOfTimetable
} from './identityApi.js'
import {
  normalizeSemesterType,
  validateAcademicYear
} from '../../desktop-shared/publishIdentity.js'
import { fail, optionalText, requireId, requireText } from './validators.js'

const TIMETABLE_COLUMNS = `
  t.id, t.title, t.effective_from, t.coordinator, t.convener,
  t.start_time, t.period_minutes, t.lunch_minutes, t.period_count,
  t.academic_year, t.semester_type,
  EXISTS (SELECT 1 FROM publications p
          WHERE p.timetable_id = t.id AND p.status = 'published'
            AND p.environment = 'production') AS identity_locked,
  (SELECT COUNT(*) FROM slots s
   JOIN sections sec ON sec.id = s.section_id
   WHERE sec.timetable_id = t.id) AS slot_count,
  (SELECT MAX(s.start_period + s.span - 1) FROM slots s
   JOIN sections sec ON sec.id = s.section_id
   WHERE sec.timetable_id = t.id) AS max_slot_period,
  (SELECT MAX(a.period) FROM availability a
   WHERE a.timetable_id = t.id) AS max_requested_period
`

function normalizeInteger(value) {
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim())
  return value
}

function fieldValue(timetable, camel, snake, fallback) {
  if (timetable[camel] !== undefined) return timetable[camel]
  if (timetable[snake] !== undefined) return timetable[snake]
  return fallback
}

function resolveTiming(timetable, fallback) {
  return {
    startTime: fieldValue(timetable, 'startTime', 'start_time', fallback.startTime),
    periodMinutes: normalizeInteger(
      fieldValue(timetable, 'periodMinutes', 'period_minutes', fallback.periodMinutes)
    ),
    lunchMinutes: normalizeInteger(
      fieldValue(timetable, 'lunchMinutes', 'lunch_minutes', fallback.lunchMinutes)
    ),
    periodCount: normalizeInteger(
      fieldValue(timetable, 'periodCount', 'period_count', fallback.periodCount)
    )
  }
}

function resolveAcademicYear(value, fallback) {
  const raw = value === undefined ? fallback : value
  const text = optionalText(raw)
  if (!text) return null
  const check = validateAcademicYear(text)
  if (!check.ok) fail(check.error)
  return text
}

function resolveSemesterType(value, fallback) {
  const raw = value === undefined ? fallback : value
  const text = optionalText(raw)
  if (!text) return null
  const type = normalizeSemesterType(text)
  if (!type) fail('Semester type must be Odd or Even.')
  return type
}

/** Low-level timetables INSERT. Callers own lock/validation rules. */
export function insertTimetableRow(db, fields = {}) {
  const info = db
    .prepare(
      `INSERT INTO timetables
         (title, effective_from, coordinator, convener,
          start_time, period_minutes, lunch_minutes, period_count, academic_year,
          semester_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      fields.title,
      fields.effective_from ?? null,
      fields.coordinator ?? null,
      fields.convener ?? null,
      fields.start_time ?? DEFAULT_TIMING.startTime,
      fields.period_minutes ?? DEFAULT_TIMING.periodMinutes,
      fields.lunch_minutes ?? DEFAULT_TIMING.lunchMinutes,
      fields.period_count ?? DEFAULT_TIMING.periodCount,
      fields.academic_year ?? null,
      normalizeSemesterType(fields.semester_type)
    )
  return Number(info.lastInsertRowid)
}

/**
 * Used by duplicateTimetable(). Copies the source timetable's fields, but
 * academic_year stays NULL so the user confirms the new one, and publications
 * or publish_log rows are never copied.
 */
export function insertTimetableCopy(db, source, title) {
  return insertTimetableRow(db, {
    title,
    effective_from: source?.effective_from ?? null,
    coordinator: source?.coordinator ?? null,
    convener: source?.convener ?? null,
    start_time: source?.start_time ?? DEFAULT_TIMING.startTime,
    period_minutes: source?.period_minutes ?? DEFAULT_TIMING.periodMinutes,
    lunch_minutes: source?.lunch_minutes ?? DEFAULT_TIMING.lunchMinutes,
    period_count: source?.period_count ?? DEFAULT_TIMING.periodCount,
    academic_year: null,
    semester_type: source?.semester_type ?? null
  })
}

export function maxUsedPeriod(db, timetableId) {
  const slot = db
    .prepare(
      `SELECT MAX(s.start_period + s.span - 1) AS max
       FROM slots s
       JOIN sections sec ON sec.id = s.section_id
       WHERE sec.timetable_id = ?`
    )
    .get(timetableId).max
  const request = db
    .prepare('SELECT MAX(period) AS max FROM availability WHERE timetable_id = ?')
    .get(timetableId).max
  return Math.max(Number(slot ?? 0), Number(request ?? 0))
}

export function timetablesList(db) {
  return db
    .prepare(`SELECT ${TIMETABLE_COLUMNS} FROM timetables t ORDER BY t.id`)
    .all()
    .map(withComputedTiming)
}

export function timetablesGet(db, timetableId) {
  const id = requireId(timetableId, 'Timetable')
  const row = db.prepare(`SELECT ${TIMETABLE_COLUMNS} FROM timetables t WHERE id = ?`).get(id)
  if (!row) fail('That timetable no longer exists.')
  return withComputedTiming(row)
}

export function timetablesSave(db, timetable = {}) {
  const title = requireText(timetable.title, 'Timetable title')
  const effectiveFrom = optionalText(timetable.effective_from)
  const coordinator = optionalText(timetable.coordinator)
  const convener = optionalText(timetable.convener)

  let id = null
  let existing = null
  if (timetable.id) {
    id = requireId(timetable.id, 'Timetable')
    existing = db.prepare('SELECT * FROM timetables WHERE id = ?').get(id)
    if (!existing) fail('That timetable no longer exists.')
  }

  const academicYearInput =
    timetable.academic_year !== undefined
      ? timetable.academic_year
      : timetable.academicYear !== undefined
        ? timetable.academicYear
        : existing?.academic_year
  const academicYear = resolveAcademicYear(academicYearInput, existing?.academic_year ?? null)

  const semesterTypeInput =
    timetable.semester_type !== undefined
      ? timetable.semester_type
      : timetable.semesterType !== undefined
        ? timetable.semesterType
        : existing?.semester_type
  const semesterType = resolveSemesterType(
    semesterTypeInput,
    existing?.semester_type ?? null
  )

  const yearChanged = Boolean(existing && academicYear !== (existing.academic_year ?? null))
  const semesterTypeChanged = Boolean(
    existing && semesterType !== (existing.semester_type ?? null)
  )
  if (yearChanged || semesterTypeChanged) {
    if (isTimetablePublished(db, id)) {
      const labels = sectionLabelsOfTimetable(db, id)
      fail(
        `Academic year and semester type are locked for ${labels.length ? labels.join(', ') : `"${existing.title}"`} because this timetable is published in production. Unpublish it first.`
      )
    }
  }

  // Missing timing fields on create inherit the previous timetable's values if
  // one exists, otherwise the classic defaults. On edit they keep the row's own.
  const previous =
    existing ??
    db
      .prepare(
        `SELECT start_time, period_minutes, lunch_minutes, period_count
         FROM timetables ORDER BY id DESC LIMIT 1`
      )
      .get()
  const fallback = previous ? timingFromTimetable(previous) : { ...DEFAULT_TIMING }
  const timing = resolveTiming(timetable, fallback)

  const check = validateTiming(timing)
  if (!check.ok) {
    fail(check.errors.map((entry) => entry.message).join(' '))
  }

  if (id) {
    const used = maxUsedPeriod(db, id)
    if (used > timing.periodCount) {
      fail(
        `This timetable still has classes or requests in P${used}. Move them before choosing fewer periods.`
      )
    }
    const result = db
      .prepare(
        `UPDATE timetables
         SET title = ?, effective_from = ?, coordinator = ?, convener = ?,
             start_time = ?, period_minutes = ?, lunch_minutes = ?, period_count = ?,
             academic_year = ?, semester_type = ?
         WHERE id = ?`
      )
      .run(
        title,
        effectiveFrom,
        coordinator,
        convener,
        String(timing.startTime).trim(),
        timing.periodMinutes,
        timing.lunchMinutes,
        timing.periodCount,
        academicYear,
        semesterType,
        id
      )
    if (!result.changes) fail('That timetable no longer exists.')
  } else {
    id = insertTimetableRow(db, {
      title,
      effective_from: effectiveFrom,
      coordinator,
      convener,
      start_time: String(timing.startTime).trim(),
      period_minutes: timing.periodMinutes,
      lunch_minutes: timing.lunchMinutes,
      period_count: timing.periodCount,
      academic_year: academicYear,
      semester_type: semesterType
    })
  }

  const saved = db.prepare(`SELECT ${TIMETABLE_COLUMNS} FROM timetables t WHERE t.id = ?`).get(id)
  return withComputedTiming(saved)
}

/** timetables:delete — blocked while any publication has status 'published'. */
export function timetablesDelete(db, timetableId) {
  const id = requireId(timetableId, 'Timetable')
  const row = db.prepare('SELECT id, title FROM timetables WHERE id = ?').get(id)
  if (!row) fail('That timetable no longer exists.')
  if (isTimetablePublished(db, id)) {
    fail(`"${row.title}" is published. Unpublish it first.`)
  }
  db.prepare('DELETE FROM timetables WHERE id = ?').run(id)
  return { id }
}
