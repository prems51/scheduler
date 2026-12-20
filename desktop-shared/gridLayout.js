// Pure layout engine for the master timetable grid.
// It takes the rows returned by slots:listBySection and decides, for each day:
// how many lanes (sub-rows) that day needs, which lane every slot sits in, and
// the colSpan/rowSpan the table has to paint. No React and no database here.
//
// Round-2 rule: an activity that overlaps a class gets its OWN lane below the
// class lanes, so the class and the activity are both visible.

import { batchLabel, sectionCodeLabel } from './labels.js'
import {
  DEFAULT_TIMING,
  LUNCH_AFTER,
  computePeriods,
  formatTime12Hour as formatTime12HourShared,
  formatTimeRange12Hour as formatTimeRange12HourShared
} from '../src/shared/timing.js'

export { LUNCH_AFTER }

// Default-shape constants kept for callers that only need the fixed grid
// (8 period columns, lunch after P4). Real clock times come from the active
// timetable through src/shared/timing.js.
const DEFAULT_TABLE = computePeriods(DEFAULT_TIMING)

export const PERIODS = DEFAULT_TABLE.periods.map((period) => ({
  no: period.no,
  start: period.start,
  end: period.end
}))

export const LUNCH = { start: DEFAULT_TABLE.lunch.start, end: DEFAULT_TABLE.lunch.end }

export function formatTime12Hour(value) {
  return formatTime12HourShared(value)
}

export function formatTimeRange12Hour(start, end) {
  return formatTimeRange12HourShared(start, end)
}

export const DAYS = [
  { value: 1, label: 'MON' },
  { value: 2, label: 'TUE' },
  { value: 3, label: 'WED' },
  { value: 4, label: 'THU' },
  { value: 5, label: 'FRI' },
  { value: 6, label: 'SAT' }
]

export const DAY_LABELS = Object.fromEntries(DAYS.map((day) => [day.value, day.label]))

// Every day shows at least two lanes so batch/elective groups can sit side by side.
export const MIN_LANES = 2

const PERIOD_COUNT = PERIODS.length
const MIN_PERIOD_COUNT = 5

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max)
}

/** 5..8 is supported; anything else falls back to the classic 8 columns. */
function normalizePeriodCount(value) {
  const count = Math.trunc(Number(value))
  return Number.isFinite(count) && count >= MIN_PERIOD_COUNT && count <= PERIOD_COUNT
    ? count
    : PERIOD_COUNT
}

function toWholeNumber(value, fallback) {
  const number = Math.trunc(Number(value))
  return Number.isFinite(number) ? number : fallback
}

export function isActivitySlot(slot) {
  return String(slot?.kind ?? '').toUpperCase() === 'ACTIVITY'
}

export function hasBatch(slot) {
  return slot?.batch_no !== null && slot?.batch_no !== undefined && slot?.batch_no !== ''
}

/** A slot is parallel when it only covers a batch or a parallel elective. */
function isParallel(slot) {
  return hasBatch(slot) || Boolean(slot.elective_group)
}

/**
 * Period column of a slot, limited so it can never run into the lunch column
 * and never past the last period of this timetable. The backend rejects those
 * slots; this keeps the table valid if old data ever slips through.
 */
export function columnsFor(slot, periodCount = PERIOD_COUNT) {
  const count = normalizePeriodCount(periodCount)
  const start = clamp(toWholeNumber(slot.start_period, 1), 1, count)
  const lastColumn = start <= LUNCH_AFTER ? LUNCH_AFTER : count
  const span = clamp(toWholeNumber(slot.span, 1), 1, lastColumn - start + 1)
  return { start, span }
}

/** True when two slots share at least one period column of the same day. */
export function rangesOverlap(a, b, periodCount = PERIOD_COUNT) {
  const left = columnsFor(a, periodCount)
  const right = columnsFor(b, periodCount)
  return left.start < right.start + right.span && right.start < left.start + left.span
}

function preferredLane(slot) {
  return hasBatch(slot) ? toWholeNumber(slot.batch_no, 1) - 1 : null
}

function compareSlots(a, b, periodCount = PERIOD_COUNT) {
  const columnsA = columnsFor(a, periodCount)
  const columnsB = columnsFor(b, periodCount)
  if (columnsA.start !== columnsB.start) return columnsA.start - columnsB.start

  // Batch 1 before batch 2 before batch 3, so the preferred lane is claimed first.
  const laneA = preferredLane(a)
  const laneB = preferredLane(b)
  if (laneA !== null && laneB !== null && laneA !== laneB) return laneA - laneB

  // Electives in the same group keep their data order.
  return toWholeNumber(a.id, 0) - toWholeNumber(b.id, 0)
}

function isFree(occupied, lane, start, span) {
  for (let period = start; period < start + span; period += 1) {
    if (occupied[lane].has(period)) return false
  }
  return true
}

function occupy(occupied, lane, laneSpan, start, span) {
  for (let row = lane; row < lane + laneSpan; row += 1) {
    for (let period = start; period < start + span; period += 1) {
      occupied[row].add(period)
    }
  }
}

/** Busiest period of the class slots decides how many class lanes the day needs. */
function classLaneCountFor(classes, overlapped, periodCount = PERIOD_COUNT) {
  let busiest = 0
  for (let period = 1; period <= periodCount; period += 1) {
    let active = 0
    for (const slot of classes) {
      // A whole-section class that touches nothing renders across all lanes.
      if (!isParallel(slot) && !overlapped.get(slot)) continue
      const { start, span } = columnsFor(slot, periodCount)
      if (period >= start && period < start + span) active += 1
    }
    if (active > busiest) busiest = active
  }
  return Math.max(1, busiest)
}

/**
 * Plans one day.
 *
 * 1. Class slots (L/T/P) are lane-partitioned as before; a whole-section
 *    class that nothing touches spans every lane of the day.
 * 2. An activity that overlaps no class and no other activity spans every lane
 *    (SUPER - 30 on Wednesday P7-P8).
 * 3. An activity that does overlap something gets its own lane BELOW the class
 *    lanes, so nothing is hidden; overlapping activities stack like classes.
 *
 * The returned placements guarantee rectangles that never overlap.
 */
function planDay(daySlots, minLanes, periodCount = PERIOD_COUNT) {
  const classes = daySlots.filter((slot) => !isActivitySlot(slot))
  const activities = daySlots.filter((slot) => isActivitySlot(slot))

  const classOverlapped = new Map()
  for (const slot of classes) {
    classOverlapped.set(
      slot,
      classes.some((other) => other !== slot && rangesOverlap(other, slot, periodCount))
    )
  }
  const classLanes = Math.max(minLanes, classLaneCountFor(classes, classOverlapped, periodCount))

  const isolated = activities.filter(
    (activity) =>
      !classes.some((slot) => rangesOverlap(slot, activity, periodCount)) &&
      !activities.some((other) => other !== activity && rangesOverlap(other, activity, periodCount))
  )
  const stacked = activities.filter((activity) => !isolated.includes(activity))

  // One lane per concurrent stacked activity, deepest lane last.
  const activityLanes = []
  const activityLaneOf = new Map()
  for (const activity of [...stacked].sort((a, b) => compareSlots(a, b, periodCount))) {
    const { start, span } = columnsFor(activity, periodCount)
    let lane = activityLanes.findIndex((taken) => {
      for (let period = start; period < start + span; period += 1) {
        if (taken.has(period)) return false
      }
      return true
    })
    if (lane === -1) {
      activityLanes.push(new Set())
      lane = activityLanes.length - 1
    }
    for (let period = start; period < start + span; period += 1) {
      activityLanes[lane].add(period)
    }
    activityLaneOf.set(activity, lane)
  }

  const totalLanes = classLanes + activityLanes.length
  const occupied = Array.from({ length: classLanes }, () => new Set())
  const placements = new Map()

  for (const slot of [...classes].sort((a, b) => compareSlots(a, b, periodCount))) {
    const { start, span } = columnsFor(slot, periodCount)
    const touchedByActivity = activities.some((activity) => rangesOverlap(activity, slot, periodCount))

    if (!isParallel(slot) && !classOverlapped.get(slot)) {
      // Nothing touches it: the old full-height cell. Only an activity lane
      // below it keeps it inside the class block.
      placements.set(slot, { lane: 0, laneSpan: touchedByActivity ? classLanes : totalLanes })
      occupy(occupied, 0, classLanes, start, span)
      continue
    }

    const wanted = preferredLane(slot)
    let lane =
      wanted !== null && wanted < classLanes && isFree(occupied, wanted, start, span)
        ? wanted
        : -1
    if (lane === -1) {
      lane = occupied.findIndex((_, index) => isFree(occupied, index, start, span))
    }
    if (lane === -1) lane = classLanes - 1

    occupy(occupied, lane, 1, start, span)
    placements.set(slot, { lane, laneSpan: 1 })
  }

  for (const activity of isolated) placements.set(activity, { lane: 0, laneSpan: totalLanes })
  for (const activity of stacked) {
    placements.set(activity, { lane: classLanes + activityLaneOf.get(activity), laneSpan: 1 })
  }

  return { laneCount: totalLanes, placements }
}

/**
 * Builds the whole table matrix.
 *
 * Each day gets `laneCount` lane rows filled with:
 *   { type: 'slot', slot, lane, laneSpan, colSpan, period }
 *   { type: 'covered' }   -- painted by a rowSpan/colSpan above or at the left
 *   { type: 'empty' }
 */
export function buildGrid(slots = [], options = {}) {
  const minLanes = Math.max(1, toWholeNumber(options.minLanes, MIN_LANES))
  const periodCount = normalizePeriodCount(options.periodCount)
  const collisions = []
  const days = []
  let totalLaneRows = 0

  for (const day of DAYS) {
    const daySlots = slots.filter((slot) => toWholeNumber(slot.day, 0) === day.value)
    const { laneCount, placements } = planDay(daySlots, minLanes, periodCount)
    const rows = Array.from({ length: laneCount }, () => Array(periodCount).fill(null))

    for (const slot of [...daySlots].sort((a, b) => compareSlots(a, b, periodCount))) {
      const { start, span } = columnsFor(slot, periodCount)
      const placement = placements.get(slot) || { lane: 0, laneSpan: laneCount }
      const lane = clamp(placement.lane, 0, laneCount - 1)
      const laneSpan = clamp(placement.laneSpan, 1, laneCount - lane)

      let blocked = false
      for (let row = lane; row < lane + laneSpan && !blocked; row += 1) {
        for (let column = start - 1; column < start - 1 + span; column += 1) {
          if (rows[row][column]) {
            blocked = true
            break
          }
        }
      }
      if (blocked) {
        collisions.push(slot)
        continue
      }

      rows[lane][start - 1] = { type: 'slot', slot, lane, laneSpan, colSpan: span, period: start }
      for (let row = lane; row < lane + laneSpan; row += 1) {
        for (let column = start - 1; column < start - 1 + span; column += 1) {
          if (row === lane && column === start - 1) continue
          rows[row][column] = { type: 'covered' }
        }
      }
    }

    for (let row = 0; row < laneCount; row += 1) {
      for (let column = 0; column < periodCount; column += 1) {
        if (!rows[row][column]) rows[row][column] = { type: 'empty' }
      }
    }

    totalLaneRows += laneCount
    days.push({ day: day.value, label: day.label, laneCount, rows })
  }

  return { days, totalLaneRows, collisions, periodCount }
}

/** The slot anchor covering one day/period, or null for an empty cell. */
export function slotCellAt(grid, day, period) {
  const dayData = grid?.days?.find((entry) => entry.day === day)
  if (!dayData) return null
  for (const row of dayData.rows) {
    for (const cell of row) {
      if (cell.type === 'slot' && period >= cell.period && period < cell.period + cell.colSpan) {
        return cell
      }
    }
  }
  return null
}

function teacherText(slot) {
  if (Array.isArray(slot.teacher_codes)) {
    return slot.teacher_codes.map((code) => String(code).trim()).filter(Boolean).join('/')
  }
  return String(slot.teacher_codes ?? '')
    .split('/')
    .map((code) => code.trim())
    .filter(Boolean)
    .join('/')
}

/**
 * The centred lines printed inside one cell of the section grid:
 *   whole-section lecture -> subject (kind) / teachers / venue
 *   batch practical       -> subject (kind) A1 / teachers venue
 *   merged lecture        -> …plus a small "Merged: 5-A, 5-C" line
 *   activity              -> its label, and the venue when it has one
 */
export function slotLines(slot) {
  const kind = String(slot.kind || 'L').toUpperCase()
  const venue = String(slot.venue_code ?? '').trim()

  if (kind === 'ACTIVITY') {
    return [String(slot.label ?? '').trim() || 'ACTIVITY', venue].filter(Boolean)
  }

  const code = String(slot.subject_code ?? '').trim() || 'Subject'
  const teachers = teacherText(slot)
  const merged = slot.merge_label ? String(slot.merge_label).trim() : ''

  if (hasBatch(slot)) {
    const head = `${code} (${kind}) ${batchLabel(slot.section_name, slot.batch_no)}`
    const detail = [teachers, venue].filter(Boolean).join(' ')
    return [...(detail ? [head, detail] : [head]), merged].filter(Boolean)
  }

  return [`${code} (${kind})`, teachers, venue, merged].filter(Boolean)
}

/**
 * The centred lines printed inside one cell of a generated view:
 *   faculty view: subject (kind) / section(+batch or merged sections) / venue
 *   venue view:   subject (kind) / section(+batch or merged sections) / teachers
 */
export function viewLines(slot, mode) {
  const kind = String(slot.kind || 'L').toUpperCase()
  const venue = String(slot.venue_code ?? '').trim()

  if (kind === 'ACTIVITY') {
    return [String(slot.label ?? '').trim() || 'ACTIVITY', venue].filter(Boolean)
  }

  const code = String(slot.subject_code ?? '').trim() || 'Subject'
  const where =
    String(slot.merged_label ?? '').trim() ||
    sectionCodeLabel(slot.semester, slot.section_name, slot.batch_no)

  if (mode === 'faculty') {
    return [`${code} (${kind})`, where, venue].filter(Boolean)
  }

  const teachers = teacherText(slot)
  return [`${code} (${kind})`, where, teachers].filter(Boolean)
}
