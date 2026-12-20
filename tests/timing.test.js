import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TIMING,
  computePeriods,
  formatRange24,
  formatRangeSheet,
  formatTime12Hour,
  periodLabel,
  timingSummary,
  validateTiming
} from '../src/shared/timing.js'

describe('shared timing module', () => {
  it('DEFAULT_TIMING reproduces the old table exactly', () => {
    expect(DEFAULT_TIMING).toEqual({
      startTime: '09:05',
      periodMinutes: 55,
      lunchMinutes: 55,
      periodCount: 8
    })

    const { periods, lunch } = computePeriods(DEFAULT_TIMING)
    expect(periods).toHaveLength(8)
    expect(periods.map((period) => [period.no, period.start, period.end])).toEqual([
      [1, '09:05', '10:00'],
      [2, '10:00', '10:55'],
      [3, '10:55', '11:50'],
      [4, '11:50', '12:45'],
      [5, '13:40', '14:35'],
      [6, '14:35', '15:30'],
      [7, '15:30', '16:25'],
      [8, '16:25', '17:20']
    ])
    expect(lunch).toEqual({
      startMin: 12 * 60 + 45,
      endMin: 13 * 60 + 40,
      start: '12:45',
      end: '13:40'
    })
    expect(periods[0]).toMatchObject({ no: 1, startMin: 545, endMin: 600 })
  })

  it('computes the 09:00 / 60 / 55 example with lunch between P4 and P5', () => {
    const { periods, lunch } = computePeriods({
      startTime: '09:00',
      periodMinutes: 60,
      lunchMinutes: 55
    })
    expect(periods.map((period) => [period.no, period.start, period.end])).toEqual([
      [1, '09:00', '10:00'],
      [2, '10:00', '11:00'],
      [3, '11:00', '12:00'],
      [4, '12:00', '13:00'],
      [5, '13:55', '14:55'],
      [6, '14:55', '15:55'],
      [7, '15:55', '16:55'],
      [8, '16:55', '17:55']
    ])
    expect(lunch).toMatchObject({ start: '13:00', end: '13:55', startMin: 780, endMin: 835 })
  })

  it('supports 5 to 8 periods with lunch still between P4 and P5', () => {
    for (const periodCount of [5, 6, 7, 8]) {
      const { periods, lunch } = computePeriods({
        startTime: '09:00',
        periodMinutes: 60,
        lunchMinutes: 55,
        periodCount
      })
      expect(periods).toHaveLength(periodCount)
      expect(periods.map((period) => period.no)).toEqual(
        Array.from({ length: periodCount }, (_, index) => index + 1)
      )
      expect(lunch).toMatchObject({ start: '13:00', end: '13:55' })
      expect(periods[4]).toMatchObject({ no: 5, start: '13:55', end: '14:55' })
    }

    const six = computePeriods({
      startTime: '09:00',
      periodMinutes: 60,
      lunchMinutes: 55,
      periodCount: 6
    })
    expect(six.periods[5]).toMatchObject({ no: 6, start: '14:55', end: '15:55' })
  })

  it('formats 24-hour ranges and the current sheet style', () => {
    const { periods, lunch } = computePeriods({
      startTime: '09:00',
      periodMinutes: 60,
      lunchMinutes: 55
    })
    expect(formatRange24(periods[2])).toBe('11:00-12:00')
    expect(formatRange24(lunch)).toBe('13:00-13:55')

    // Default style must match the existing PDF/Excel/UI format exactly.
    expect(formatRangeSheet(periods[0])).toBe('9:00–10:00 AM')
    expect(formatRangeSheet(periods[2])).toBe('11:00 AM–12:00 PM')
    expect(formatRangeSheet(periods[3])).toBe('12:00–1:00 PM')
    expect(formatRangeSheet(lunch)).toBe('1:00–1:55 PM')
    expect(formatTime12Hour('12:00')).toBe('12:00 PM')
    expect(formatTime12Hour('13:00')).toBe('1:00 PM')
    expect(formatTime12Hour('00:05')).toBe('12:05 AM')

    const classic = computePeriods(DEFAULT_TIMING)
    expect(formatRangeSheet(classic.periods[0])).toBe('9:05–10:00 AM')
    expect(formatRangeSheet(classic.periods[3])).toBe('11:50 AM–12:45 PM')
    expect(formatRangeSheet(classic.lunch)).toBe('12:45–1:40 PM')
    expect(formatRangeSheet(classic.periods[7])).toBe('4:25–5:20 PM')
  })

  it('builds period labels and timing summaries', () => {
    const { periods } = computePeriods(DEFAULT_TIMING)
    expect(periodLabel(3, DEFAULT_TIMING)).toBe('P3 (10:55-11:50)')
    expect(periodLabel(periods[0])).toBe('P1 (09:05-10:00)')
    expect(periodLabel(8, { startTime: '09:00', periodMinutes: 60, lunchMinutes: 55 })).toBe(
      'P8 (16:55-17:55)'
    )
    expect(timingSummary({ startTime: '09:00', periodMinutes: 60, lunchMinutes: 55 })).toBe(
      '09:00 start, 60 min lectures, 8 periods'
    )
    expect(
      timingSummary({ startTime: '09:00', periodMinutes: 60, lunchMinutes: 55, periodCount: 6 })
    ).toBe('09:00 start, 60 min lectures, 6 periods')
  })

  it('accepts the valid limits and rejects values outside them', () => {
    expect(validateTiming(DEFAULT_TIMING)).toEqual({ ok: true, errors: [] })
    expect(validateTiming({ startTime: '05:00', periodMinutes: 30, lunchMinutes: 15 }).ok).toBe(true)
    expect(validateTiming({ startTime: '14:00', periodMinutes: 60, lunchMinutes: 119 }).ok).toBe(true)

    const fields = (timing) => validateTiming(timing).errors.map((entry) => entry.field)

    expect(fields({ startTime: '04:59', periodMinutes: 55, lunchMinutes: 55 })).toContain('startTime')
    expect(fields({ startTime: '14:01', periodMinutes: 55, lunchMinutes: 55 })).toContain('startTime')
    expect(fields({ startTime: '9:05', periodMinutes: 55, lunchMinutes: 55 })).toContain('startTime')
    expect(fields({ startTime: '25:00', periodMinutes: 55, lunchMinutes: 55 })).toContain('startTime')
    expect(fields({ startTime: '09:00', periodMinutes: 29, lunchMinutes: 55 })).toContain(
      'periodMinutes'
    )
    expect(fields({ startTime: '09:00', periodMinutes: 121, lunchMinutes: 55 })).toContain(
      'periodMinutes'
    )
    expect(fields({ startTime: '09:00', periodMinutes: 55.5, lunchMinutes: 55 })).toContain(
      'periodMinutes'
    )
    expect(fields({ startTime: '09:00', periodMinutes: 55, lunchMinutes: 14 })).toContain(
      'lunchMinutes'
    )
    expect(fields({ startTime: '09:00', periodMinutes: 55, lunchMinutes: 121 })).toContain(
      'lunchMinutes'
    )
    expect(
      fields({ startTime: '09:00', periodMinutes: 55, lunchMinutes: 55, periodCount: 4 })
    ).toContain('periodCount')
    expect(
      fields({ startTime: '09:00', periodMinutes: 55, lunchMinutes: 55, periodCount: 9 })
    ).toContain('periodCount')
    expect(
      fields({ startTime: '09:00', periodMinutes: 55, lunchMinutes: 55, periodCount: 6.5 })
    ).toContain('periodCount')
  })

  it('rejects a timetable whose last period would pass midnight', () => {
    // 14:00 + 8*60 + 120 = 24:00 -> one minute past 23:59.
    const invalid = validateTiming({ startTime: '14:00', periodMinutes: 60, lunchMinutes: 120 })
    expect(invalid.ok).toBe(false)
    expect(invalid.errors[0].message).toMatch(/midnight|23:59/i)
    expect(() => computePeriods({ startTime: '14:00', periodMinutes: 60, lunchMinutes: 120 })).toThrow()

    // 14:00 + 8*60 + 119 = 23:59 is the last allowed finish.
    expect(validateTiming({ startTime: '14:00', periodMinutes: 60, lunchMinutes: 119 }).ok).toBe(true)

    // With 5 periods the same start and lunch finish at 23:00.
    expect(
      validateTiming({
        startTime: '14:00',
        periodMinutes: 60,
        lunchMinutes: 120,
        periodCount: 5
      }).ok
    ).toBe(true)
  })
})
