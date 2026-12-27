// timing.js — single source of truth for lecture clock times.
// Pure JavaScript: no Electron, no DOM, no database. Imported by the main
// process, the renderer and the shared sheet/export code.
//
// Periods are always stored by NUMBER (1 to 8) with lunch between P4 and P5.
// Only the clock times and how many periods a timetable uses (5 to 8) are
// configurable per timetable.

export const DEFAULT_TIMING = Object.freeze({
  startTime: '09:05',
  periodMinutes: 55,
  lunchMinutes: 55,
  periodCount: 8
})

export const PERIOD_NUMBERS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8])
export const MIN_PERIOD_COUNT = 5
export const MAX_PERIOD_COUNT = 8
export const LUNCH_AFTER = 4

const START_MIN = 5 * 60 // 05:00
const START_MAX = 14 * 60 // 14:00
const PERIOD_MIN = 30
const PERIOD_MAX = 120
const LUNCH_MIN = 15
const LUNCH_MAX = 120
const LAST_MINUTE_OF_DAY = 23 * 60 + 59

const TIME_PATTERN = /^(\d{2}):([0-5]\d)$/

/** "09:05" -> 545 minutes past midnight; anything else -> null. */
export function parseTime(value) {
  const match = TIME_PATTERN.exec(String(value ?? '').trim())
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59) return null
  return hour * 60 + minute
}

/** 545 -> "09:05". Times past midnight wrap only if a caller ignores validation. */
export function minutesToTime(totalMinutes) {
  const total = Math.max(0, Math.trunc(Number(totalMinutes) || 0))
  const hour = Math.floor(total / 60) % 24
  const minute = total % 60
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/** Fills in the default period count for older timing objects. */
export function normalizeTiming(timing = {}) {
  const source = timing && typeof timing === 'object' ? timing : {}
  return {
    startTime: typeof source.startTime === 'string' ? source.startTime.trim() : source.startTime,
    periodMinutes: source.periodMinutes,
    lunchMinutes: source.lunchMinutes,
    periodCount: source.periodCount === undefined ? DEFAULT_TIMING.periodCount : source.periodCount
  }
}

/**
 * Checks the timing fields against the supported limits.
 * Returns { ok, errors: [{ field, message }] }.
 */
export function validateTiming(timing = {}) {
  const errors = []
  const source = normalizeTiming(timing)
  const startTime = source.startTime
  const startMinutes = parseTime(startTime)

  if (startMinutes === null) {
    errors.push({
      field: 'startTime',
      message: 'Start time must be a 24-hour time like 09:05 (HH:MM).'
    })
  } else if (startMinutes < START_MIN || startMinutes > START_MAX) {
    errors.push({
      field: 'startTime',
      message: 'Start time must be between 05:00 and 14:00.'
    })
  }

  const periodMinutes = source.periodMinutes
  if (!Number.isInteger(periodMinutes) || periodMinutes < PERIOD_MIN || periodMinutes > PERIOD_MAX) {
    errors.push({
      field: 'periodMinutes',
      message: 'Lecture duration must be a whole number of minutes between 30 and 120.'
    })
  }

  const lunchMinutes = source.lunchMinutes
  if (!Number.isInteger(lunchMinutes) || lunchMinutes < LUNCH_MIN || lunchMinutes > LUNCH_MAX) {
    errors.push({
      field: 'lunchMinutes',
      message: 'Lunch duration must be a whole number of minutes between 15 and 120.'
    })
  }

  const periodCount = source.periodCount
  if (
    !Number.isInteger(periodCount) ||
    periodCount < MIN_PERIOD_COUNT ||
    periodCount > MAX_PERIOD_COUNT
  ) {
    errors.push({
      field: 'periodCount',
      message: `Number of periods must be a whole number from ${MIN_PERIOD_COUNT} to ${MAX_PERIOD_COUNT}.`
    })
  }

  if (errors.length === 0) {
    const endMinutes = startMinutes + periodCount * periodMinutes + lunchMinutes
    if (endMinutes > LAST_MINUTE_OF_DAY) {
      errors.push({
        field: 'endTime',
        message: 'The last period must end by 23:59; it cannot pass midnight.'
      })
    }
  }

  return { ok: errors.length === 0, errors }
}

/**
 * Builds the period objects (P1..periodCount) and the lunch object between
 * P4 and P5. Returns { periods: [{ no, startMin, endMin, start, end }], lunch }.
 * Throws if the timing is invalid (call validateTiming first for user input).
 */
export function computePeriods(timing = DEFAULT_TIMING) {
  const normalized = normalizeTiming(timing)
  const check = validateTiming(normalized)
  if (!check.ok) {
    throw new RangeError(check.errors[0]?.message ?? 'Invalid lecture timing.')
  }

  const startMinutes = parseTime(normalized.startTime)
  const periodMinutes = Number(normalized.periodMinutes)
  const lunchMinutes = Number(normalized.lunchMinutes)
  const periodCount = Number(normalized.periodCount)
  const periods = []
  let cursor = startMinutes
  let lunch = null

  for (let no = 1; no <= periodCount; no += 1) {
    const endMin = cursor + periodMinutes
    periods.push({
      no,
      startMin: cursor,
      endMin,
      start: minutesToTime(cursor),
      end: minutesToTime(endMin)
    })
    cursor = endMin
    if (no === LUNCH_AFTER) {
      const lunchEnd = cursor + lunchMinutes
      lunch = {
        startMin: cursor,
        endMin: lunchEnd,
        start: minutesToTime(cursor),
        end: minutesToTime(lunchEnd)
      }
      cursor = lunchEnd
    }
  }

  return { periods, lunch }
}

/** "09:05 AM" — the format the Excel headers and app use for one time. */
export function formatTime12Hour(value) {
  const minutes = parseTime(value)
  if (minutes === null) throw new RangeError(`Invalid time "${value}". Expected HH:MM.`)
  const hour = Math.floor(minutes / 60)
  const minute = minutes % 60
  const suffix = hour < 12 ? 'AM' : 'PM'
  const hour12 = hour % 12 || 12
  return `${hour12}:${String(minute).padStart(2, '0')} ${suffix}`
}

/** "9:05–10:00 AM" — the current PDF, grid and view header style. */
export function formatTimeRange12Hour(start, end) {
  const formattedStart = formatTime12Hour(start)
  const formattedEnd = formatTime12Hour(end)
  const startSuffix = formattedStart.slice(-2)
  const endSuffix = formattedEnd.slice(-2)
  const startClock = formattedStart.slice(0, -3)
  const endClock = formattedEnd.slice(0, -3)

  return startSuffix === endSuffix
    ? `${startClock}–${endClock} ${endSuffix}`
    : `${formattedStart}–${formattedEnd}`
}

function rangeEndpoints(period) {
  if (period && typeof period === 'object') {
    if (period.startMin !== undefined && period.endMin !== undefined) {
      return { start: minutesToTime(period.startMin), end: minutesToTime(period.endMin) }
    }
    if (period.start && period.end) return { start: period.start, end: period.end }
  }
  throw new RangeError('Expected a period with start and end times.')
}

/** "09:05-10:00" — compact 24-hour range used in labels and summaries. */
export function formatRange24(period) {
  const { start, end } = rangeEndpoints(period)
  return `${start}-${end}`
}

/** Department-sheet header range in the app's existing 12-hour style. */
export function formatRangeSheet(period) {
  const { start, end } = rangeEndpoints(period)
  return formatTimeRange12Hour(start, end)
}

/** "P3 (10:55-11:50)" for a period object or period number. */
export function periodLabel(period, timing = DEFAULT_TIMING) {
  if (typeof period === 'number' || typeof period === 'string') {
    const { periods } = computePeriods(timing)
    const found = periods.find((entry) => entry.no === Number(period))
    if (!found) return `P${period}`
    return `P${found.no} (${formatRange24(found)})`
  }
  return `P${period?.no} (${formatRange24(period)})`
}

/** "09:00 start, 60 min lectures, 6 periods" for tooltips and summaries. */
export function timingSummary(timing = DEFAULT_TIMING) {
  const source = normalizeTiming(timing)
  return `${source.startTime} start, ${source.periodMinutes} min lectures, ${source.periodCount} periods`
}

/**
 * True when a slot that starts at startPeriod and lasts span periods crosses
 * the lunch break between P4 and P5.
 */
export function isCrossingLunch(startPeriod, span = 1) {
  const start = Number(startPeriod)
  const length = Math.max(1, Number(span ?? 1))
  if (!Number.isFinite(start) || !Number.isFinite(length)) return false
  return start <= LUNCH_AFTER && start + length - 1 > LUNCH_AFTER
}

/**
 * Clock times for one slot, computed only from the timetable's own timing
 * fields (never the legacy periods table). Returns { start, end } in 24-hour
 * "HH:mm", or null when the slot is outside the timetable's periods or the
 * timing is invalid.
 */
export function getSlotTimes(timetable, startPeriod, span = 1) {
  const timing = timingFromTimetable(timetable)
  if (!validateTiming(timing).ok) return null
  const start = Number(startPeriod)
  const length = Number(span ?? 1)
  if (!Number.isInteger(start) || !Number.isInteger(length) || start < 1 || length < 1) {
    return null
  }
  const endPeriod = start + length - 1
  if (endPeriod > timing.periodCount) return null
  const { periods } = computePeriods(timing)
  return { start: periods[start - 1].start, end: periods[endPeriod - 1].end }
}

/** Reads the timing fields out of a timetables row (or timing object). */
export function timingFromTimetable(row) {
  if (!row) return { ...DEFAULT_TIMING }
  if (
    row.start_time !== undefined ||
    row.period_minutes !== undefined ||
    row.lunch_minutes !== undefined ||
    row.period_count !== undefined
  ) {
    return {
      startTime: row.start_time ?? DEFAULT_TIMING.startTime,
      periodMinutes: Number(row.period_minutes ?? DEFAULT_TIMING.periodMinutes),
      lunchMinutes: Number(row.lunch_minutes ?? DEFAULT_TIMING.lunchMinutes),
      periodCount: Number(row.period_count ?? DEFAULT_TIMING.periodCount)
    }
  }
  return {
    startTime: row.startTime ?? DEFAULT_TIMING.startTime,
    periodMinutes: Number(row.periodMinutes ?? DEFAULT_TIMING.periodMinutes),
    lunchMinutes: Number(row.lunchMinutes ?? DEFAULT_TIMING.lunchMinutes),
    periodCount: Number(row.periodCount ?? DEFAULT_TIMING.periodCount)
  }
}
