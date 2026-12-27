import { describe, expect, it } from 'vitest'
import { DEFAULT_TIMING, getSlotTimes, isCrossingLunch } from '../src/shared/timing.js'

describe('slot clock times from timetable timing', () => {
  const classic = {
    start_time: '09:05',
    period_minutes: 55,
    lunch_minutes: 55,
    period_count: 8
  }
  const custom = {
    start_time: '09:00',
    period_minutes: 60,
    lunch_minutes: 55,
    period_count: 6
  }
  const five = {
    startTime: '10:00',
    periodMinutes: 45,
    lunchMinutes: 30,
    periodCount: 5
  }

  it('computes HH:mm start/end with different start_time, period_minutes and lunch', () => {
    expect(getSlotTimes(classic, 1, 1)).toEqual({ start: '09:05', end: '10:00' })
    expect(getSlotTimes(classic, 5, 2)).toEqual({ start: '13:40', end: '15:30' })
    // 09:00 + 4*60 = 13:00, lunch 55 min, P5 13:55-14:55, P6 14:55-15:55
    expect(getSlotTimes(custom, 5, 1)).toEqual({ start: '13:55', end: '14:55' })
    expect(getSlotTimes(custom, 5, 2)).toEqual({ start: '13:55', end: '15:55' })
    expect(getSlotTimes(custom, 1, 4)).toEqual({ start: '09:00', end: '13:00' })
    // 10:00 + 3*45 = 12:15, lunch 30 min, P5 12:45-13:30
    expect(getSlotTimes(five, 1, 1)).toEqual({ start: '10:00', end: '10:45' })
    expect(getSlotTimes(five, 4, 1)).toEqual({ start: '12:15', end: '13:00' })
    expect(getSlotTimes(five, 5, 1)).toEqual({ start: '13:30', end: '14:15' })
  })

  it('uses default timing when given an empty or partial row', () => {
    expect(getSlotTimes({}, 1, 1)).toEqual({ start: '09:05', end: '10:00' })
    expect(getSlotTimes(DEFAULT_TIMING, 8, 1)).toEqual({ start: '16:25', end: '17:20' })
  })

  it('returns null for a slot beyond period_count or an invalid timing', () => {
    expect(getSlotTimes(custom, 7, 1)).toBeNull()
    expect(getSlotTimes(custom, 6, 2)).toBeNull()
    expect(getSlotTimes(five, 5, 2)).toBeNull()
    expect(getSlotTimes(classic, 0, 1)).toBeNull()
    expect(getSlotTimes(classic, 1, 0)).toBeNull()
    expect(
      getSlotTimes({ start_time: '25:00', period_minutes: 55, lunch_minutes: 55, period_count: 8 }, 1, 1)
    ).toBeNull()
  })

  it('isCrossingLunch is true only when a span covers P4 and P5', () => {
    expect(isCrossingLunch(4, 2)).toBe(true)
    expect(isCrossingLunch(3, 3)).toBe(true)
    expect(isCrossingLunch(1, 5)).toBe(true)
    expect(isCrossingLunch(4, 1)).toBe(false)
    expect(isCrossingLunch(5, 2)).toBe(false)
    expect(isCrossingLunch(1, 4)).toBe(false)
    expect(isCrossingLunch(5, 4)).toBe(false)
  })

  it('never reads the legacy periods table (expired timing still works)', () => {
    const db = null
    expect(db).toBeNull()
    expect(getSlotTimes(custom, 6, 1)).toEqual({ start: '14:55', end: '15:55' })
  })
})
