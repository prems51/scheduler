// timingForm.js — pure form/preview helpers for the Timetable Setup timing
// fields. Kept free of React so they can be unit-tested directly.

import {
  DEFAULT_TIMING,
  LUNCH_AFTER,
  computePeriods,
  formatRange24,
  validateTiming
} from '@timing/timing.js'

export const TIMING_PRESETS = [
  {
    id: 'classic',
    label: `Classic (${DEFAULT_TIMING.startTime}, ${DEFAULT_TIMING.periodMinutes} min)`,
    timing: {
      startTime: DEFAULT_TIMING.startTime,
      periodMinutes: DEFAULT_TIMING.periodMinutes,
      lunchMinutes: DEFAULT_TIMING.lunchMinutes
    }
  },
  {
    id: 'nine-to-ten',
    label: '09:00, 60 min',
    timing: {
      startTime: '09:00',
      periodMinutes: 60,
      lunchMinutes: DEFAULT_TIMING.lunchMinutes
    }
  }
]

/** Timing object -> controlled form fields (strings so inputs can be cleared). */
export function timingToFormFields(timing = DEFAULT_TIMING) {
  return {
    startTime: String(timing.startTime ?? DEFAULT_TIMING.startTime),
    periodMinutes: String(timing.periodMinutes ?? ''),
    lunchMinutes: String(timing.lunchMinutes ?? ''),
    periodCount: String(timing.periodCount ?? DEFAULT_TIMING.periodCount)
  }
}

function parseNumberField(value) {
  const text = String(value ?? '').trim()
  if (text === '') return Number.NaN
  return Number(text)
}

/** Form fields -> timing object (numbers parsed, invalid values left for validation). */
export function timingFromForm(form = {}) {
  return {
    startTime: String(form.startTime ?? '').trim(),
    periodMinutes: parseNumberField(form.periodMinutes),
    lunchMinutes: parseNumberField(form.lunchMinutes),
    periodCount:
      form.periodCount === undefined || form.periodCount === null
        ? DEFAULT_TIMING.periodCount
        : parseNumberField(form.periodCount)
  }
}

/**
 * Validates form fields and returns field-keyed errors for the UI.
 * `options.maxUsedPeriod` blocks reducing the count below a period that still
 * has classes or availability requests.
 */
export function validateTimingForm(form = {}, options = {}) {
  const timing = timingFromForm(form)
  const result = validateTiming(timing)
  const errors = [...result.errors]

  const maxUsed = Number(options.maxUsedPeriod ?? 0)
  if (result.ok && maxUsed > timing.periodCount) {
    errors.push({
      field: 'periodCount',
      message: `This timetable still has classes or requests in P${maxUsed}. Move them before choosing fewer periods.`
    })
  }

  const errorsByField = {}
  for (const error of errors) {
    if (!errorsByField[error.field]) errorsByField[error.field] = error.message
  }
  return { ...result, ok: errors.length === 0, errors, timing, errorsByField }
}

/** Live preview rows: P1..periodCount plus LUNCH, and the day end time. */
export function buildTimingPreview(form = {}, options = {}) {
  const validation = validateTimingForm(form, options)
  if (!validation.ok) {
    return {
      ok: false,
      errors: validation.errors,
      errorsByField: validation.errorsByField,
      timing: validation.timing,
      rows: [],
      dayEndsAt: ''
    }
  }

  const { periods, lunch } = computePeriods(validation.timing)
  const rows = periods.map((period) => ({
    key: `P${period.no}`,
    label: `P${period.no}`,
    start: period.start,
    end: period.end,
    range: formatRange24(period),
    isLunch: false
  }))
  rows.splice(LUNCH_AFTER, 0, {
    key: 'LUNCH',
    label: 'LUNCH',
    start: lunch.start,
    end: lunch.end,
    range: formatRange24(lunch),
    isLunch: true
  })

  return {
    ok: true,
    errors: [],
    errorsByField: {},
    timing: validation.timing,
    rows,
    periods,
    lunch,
    dayEndsAt: periods[periods.length - 1].end
  }
}

/** True when the editable timing values differ (form vs saved timing). */
export function timingChanged(savedTiming, nextTiming) {
  if (!savedTiming || !nextTiming) return false
  return (
    String(savedTiming.startTime).trim() !== String(nextTiming.startTime).trim() ||
    Number(savedTiming.periodMinutes) !== Number(nextTiming.periodMinutes) ||
    Number(savedTiming.lunchMinutes) !== Number(nextTiming.lunchMinutes) ||
    Number(savedTiming.periodCount ?? DEFAULT_TIMING.periodCount) !==
      Number(nextTiming.periodCount ?? DEFAULT_TIMING.periodCount)
  )
}
