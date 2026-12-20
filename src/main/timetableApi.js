// timetableApi.js — logic behind the timetables:* IPC channels, without
// Electron so tests can drive the same code path as the renderer.

import {
  DEFAULT_TIMING,
  timingFromTimetable,
  validateTiming
} from '../shared/timing.js'
import { withComputedTiming } from './timetableTiming.js'
import { fail, optionalText, requireId, requireText } from './slotsApi.js'

const TIMETABLE_COLUMNS = `
  t.id, t.title, t.effective_from, t.coordinator, t.convener,
  t.start_time, t.period_minutes, t.lunch_minutes, t.period_count,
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
             start_time = ?, period_minutes = ?, lunch_minutes = ?, period_count = ?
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
        id
      )
    if (!result.changes) fail('That timetable no longer exists.')
  } else {
    const info = db
      .prepare(
        `INSERT INTO timetables
           (title, effective_from, coordinator, convener,
            start_time, period_minutes, lunch_minutes, period_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        title,
        effectiveFrom,
        coordinator,
        convener,
        String(timing.startTime).trim(),
        timing.periodMinutes,
        timing.lunchMinutes,
        timing.periodCount
      )
    id = Number(info.lastInsertRowid)
  }

  const saved = db.prepare(`SELECT ${TIMETABLE_COLUMNS} FROM timetables t WHERE t.id = ?`).get(id)
  return withComputedTiming(saved)
}
