import { describe, expect, it } from 'vitest'
import {
  TIMING_PRESETS,
  buildTimingPreview,
  timingChanged,
  timingFromForm,
  timingToFormFields,
  validateTimingForm
} from '../src/renderer/src/lib/timingForm.js'

const formOf = (timing) => timingToFormFields(timing)

describe('timing form and live preview (renderer pure logic)', () => {
  it('builds the preview table with P1-P8 and LUNCH between P4 and P5', () => {
    const preview = buildTimingPreview({
      startTime: '09:00',
      periodMinutes: '60',
      lunchMinutes: '55'
    })
    expect(preview.ok).toBe(true)
    expect(preview.rows.map((row) => row.label)).toEqual([
      'P1',
      'P2',
      'P3',
      'P4',
      'LUNCH',
      'P5',
      'P6',
      'P7',
      'P8'
    ])
    expect(preview.rows.map((row) => row.range)).toEqual([
      '09:00-10:00',
      '10:00-11:00',
      '11:00-12:00',
      '12:00-13:00',
      '13:00-13:55',
      '13:55-14:55',
      '14:55-15:55',
      '15:55-16:55',
      '16:55-17:55'
    ])
    expect(preview.rows[4].isLunch).toBe(true)
    expect(preview.dayEndsAt).toBe('17:55')
  })

  it('previews 5 to 8 periods and moves the day end', () => {
    const six = buildTimingPreview({
      startTime: '09:00',
      periodMinutes: '60',
      lunchMinutes: '55',
      periodCount: '6'
    })
    expect(six.ok).toBe(true)
    expect(six.rows.map((row) => row.label)).toEqual([
      'P1',
      'P2',
      'P3',
      'P4',
      'LUNCH',
      'P5',
      'P6'
    ])
    expect(six.dayEndsAt).toBe('15:55')

    const five = buildTimingPreview({
      startTime: '09:00',
      periodMinutes: '60',
      lunchMinutes: '55',
      periodCount: '5'
    })
    expect(five.rows.map((row) => row.label)).toEqual(['P1', 'P2', 'P3', 'P4', 'LUNCH', 'P5'])
    expect(five.dayEndsAt).toBe('14:55')
  })

  it('previews the classic timing with the old day end', () => {
    const preview = buildTimingPreview(
      formOf({ startTime: '09:05', periodMinutes: 55, lunchMinutes: 55 })
    )
    expect(preview.ok).toBe(true)
    expect(preview.rows[0].range).toBe('09:05-10:00')
    expect(preview.dayEndsAt).toBe('17:20')
  })

  it('reports readable field errors and blocks an invalid preview', () => {
    const badStart = validateTimingForm({
      startTime: '25:00',
      periodMinutes: '60',
      lunchMinutes: '55'
    })
    expect(badStart.ok).toBe(false)
    expect(badStart.errorsByField.startTime).toMatch(/start time/i)

    const badDuration = validateTimingForm({
      startTime: '09:00',
      periodMinutes: '5',
      lunchMinutes: '55'
    })
    expect(badDuration.ok).toBe(false)
    expect(badDuration.errorsByField.periodMinutes).toMatch(/lecture duration/i)
    expect(buildTimingPreview({ startTime: '09:00', periodMinutes: '5', lunchMinutes: '55' }).rows).toEqual([])

    const badCount = validateTimingForm({
      startTime: '09:00',
      periodMinutes: '60',
      lunchMinutes: '55',
      periodCount: '4'
    })
    expect(badCount.ok).toBe(false)
    expect(badCount.errorsByField.periodCount).toMatch(/number of periods/i)

    const empty = validateTimingForm({ startTime: '', periodMinutes: '', lunchMinutes: '' })
    expect(empty.ok).toBe(false)
    expect(empty.errors).toHaveLength(3)
  })

  it('blocks reducing the period count below a period still in use', () => {
    const form = {
      startTime: '09:00',
      periodMinutes: '60',
      lunchMinutes: '55',
      periodCount: '6'
    }
    const blocked = validateTimingForm(form, { maxUsedPeriod: 7 })
    expect(blocked.ok).toBe(false)
    expect(blocked.errorsByField.periodCount).toMatch(/P7/)
    expect(buildTimingPreview(form, { maxUsedPeriod: 7 }).rows).toEqual([])

    expect(validateTimingForm({ ...form, periodCount: '7' }, { maxUsedPeriod: 7 }).ok).toBe(true)
  })

  it('checks overflow past midnight and treats strings as numbers', () => {
    const check = validateTimingForm({
      startTime: '14:00',
      periodMinutes: '60',
      lunchMinutes: '120'
    })
    expect(check.ok).toBe(false)
    expect(check.errorsByField.endTime).toMatch(/midnight|23:59/i)
    expect(timingFromForm({ startTime: ' 09:00 ', periodMinutes: '60', lunchMinutes: '55' })).toEqual({
      startTime: '09:00',
      periodMinutes: 60,
      lunchMinutes: 55,
      periodCount: 8
    })
    expect(
      timingFromForm({
        startTime: '09:00',
        periodMinutes: '60',
        lunchMinutes: '55',
        periodCount: '6'
      })
    ).toEqual({
      startTime: '09:00',
      periodMinutes: 60,
      lunchMinutes: 55,
      periodCount: 6
    })
  })

  it('detects changed timings and offers both presets', () => {
    const saved = { startTime: '09:05', periodMinutes: 55, lunchMinutes: 55, periodCount: 8 }
    expect(timingChanged(saved, { ...saved })).toBe(false)
    expect(timingChanged(saved, { startTime: '09:00', periodMinutes: 60, lunchMinutes: 55 })).toBe(true)
    expect(timingChanged(saved, { ...saved, periodCount: 6 })).toBe(true)
    expect(TIMING_PRESETS.map((preset) => preset.id)).toEqual(['classic', 'nine-to-ten'])
    expect(TIMING_PRESETS[1].timing).toEqual({
      startTime: '09:00',
      periodMinutes: 60,
      lunchMinutes: 55
    })
  })
})
