// timetableTiming.js — main-process helper that reads a timetable's timing
// fields and computes its period clock times. Used by IPC, exports and the
// availability engine so all of them agree on the timetable's own timings.

import {
  DEFAULT_TIMING,
  computePeriods,
  timingFromTimetable,
  validateTiming
} from '../shared/timing.js'

/** Returns { startTime, periodMinutes, lunchMinutes, periodCount } for one timetable. */
export function getTimingForTimetable(db, timetableId) {
  const id = Number(timetableId)
  const row =
    Number.isInteger(id) && id > 0
      ? db
          .prepare(
            'SELECT start_time, period_minutes, lunch_minutes, period_count FROM timetables WHERE id = ?'
          )
          .get(id)
      : null
  if (!row) throw new Error('That timetable no longer exists.')

  const timing = timingFromTimetable(row)
  return validateTiming(timing).ok ? timing : { ...DEFAULT_TIMING }
}

/** Adds timing + computed periods/lunch to a timetables row for the renderer. */
export function withComputedTiming(row) {
  const timing = timingFromTimetable(row)
  const usable = validateTiming(timing).ok ? timing : { ...DEFAULT_TIMING }
  const { periods, lunch } = computePeriods(usable)
  const maxSlotPeriod = Number(row?.max_slot_period ?? 0)
  const maxRequestedPeriod = Number(row?.max_requested_period ?? 0)
  return {
    ...row,
    timing: usable,
    periods,
    lunch,
    max_used_period: Math.max(maxSlotPeriod, maxRequestedPeriod)
  }
}
