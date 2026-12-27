import { useMemo, useState } from 'react'
import Modal from '../../components/Modal'
import ConfirmDialog from '../../components/ConfirmDialog'
import { DEFAULT_TIMING, MAX_PERIOD_COUNT, MIN_PERIOD_COUNT, timingFromTimetable } from '@timing/timing.js'
import {
  buildTimetableTitle,
  suggestAcademicYear,
  validateAcademicYear
} from '@shared/publishIdentity.js'
import {
  TIMING_PRESETS,
  buildTimingPreview,
  timingChanged,
  timingFromForm,
  timingToFormFields,
  validateTimingForm
} from '../../lib/timingForm'

const PERIOD_COUNT_OPTIONS = Array.from(
  { length: MAX_PERIOD_COUNT - MIN_PERIOD_COUNT + 1 },
  (_, index) => MIN_PERIOD_COUNT + index
)

function timingConfirmMessage(periodCount) {
  return (
    `Lectures keep their period numbers (P1 to P${periodCount}); only the clock times ` +
    'or number of periods change. Teacher/venue/section requests (availability) are also ' +
    'stored by period number, so they will now refer to the new times. Continue?'
  )
}

export default function TimetableFormDialog({ timetable, defaultTiming, onClose, onSaved }) {
  const editing = Boolean(timetable?.id)
  const initialTiming = useMemo(
    () => (editing ? timingFromTimetable(timetable.timing ?? timetable) : defaultTiming ?? DEFAULT_TIMING),
    [editing, timetable, defaultTiming]
  )
  const [form, setForm] = useState(() => ({
    title: timetable?.title ?? '',
    effective_from: timetable?.effective_from ?? '',
    coordinator: timetable?.coordinator ?? '',
    convener: timetable?.convener ?? '',
    academic_year: timetable?.academic_year ?? '',
    semester_type: timetable?.semester_type ?? '',
    ...timingToFormFields(initialTiming)
  }))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)

  const validationOptions = useMemo(
    () => ({ maxUsedPeriod: editing ? Number(timetable?.max_used_period ?? 0) : 0 }),
    [editing, timetable]
  )
  const validation = useMemo(
    () => validateTimingForm(form, validationOptions),
    [form, validationOptions]
  )
  const preview = useMemo(
    () => buildTimingPreview(form, validationOptions),
    [form, validationOptions]
  )
  // Warn before changing timings when classes or requests are stored by period number.
  const hasSlots =
    Number(timetable?.slot_count ?? 0) > 0 || Number(timetable?.max_used_period ?? 0) > 0
  const identityLocked = Boolean(editing && timetable?.identity_locked)
  const suggestedYear = suggestAcademicYear(form.effective_from)
  const generatedTitle = buildTimetableTitle({
    academicYear: form.academic_year,
    semesterType: form.semester_type
  })

  const update = (key) => (event) => {
    const value = event.target.value
    setForm((previous) => ({ ...previous, [key]: value }))
    setError('')
  }

  function applyPreset(timing) {
    setForm((previous) => ({
      ...previous,
      startTime: String(timing.startTime),
      periodMinutes: String(timing.periodMinutes),
      lunchMinutes: String(timing.lunchMinutes)
    }))
    setError('')
  }

  async function persist() {
    setBusy(true)
    setError('')
    try {
      const timing = timingFromForm(form)
      const payload = {
        title: generatedTitle,
        effective_from: form.effective_from || null,
        coordinator: form.coordinator.trim() || null,
        convener: form.convener.trim() || null,
        academic_year: form.academic_year.trim() || null,
        semester_type: form.semester_type || null,
        startTime: timing.startTime,
        periodMinutes: timing.periodMinutes,
        lunchMinutes: timing.lunchMinutes,
        periodCount: timing.periodCount
      }
      if (editing) payload.id = timetable.id
      const response = await window.api.timetables.save(payload)
      if (!response.ok) {
        setError(response.error)
        return
      }
      onSaved(response.data)
    } finally {
      setBusy(false)
      setConfirmOpen(false)
    }
  }

  async function save() {
    if (!form.academic_year.trim()) {
      setError('Academic year is required to create the timetable title.')
      return
    }
    const yearCheck = validateAcademicYear(form.academic_year)
    if (!yearCheck.ok) {
      setError(yearCheck.error)
      return
    }
    if (!form.semester_type) {
      setError('Choose Odd Semester or Even Semester.')
      return
    }
    if (!validation.ok) return
    if (editing && hasSlots && timingChanged(initialTiming, validation.timing)) {
      setConfirmOpen(true)
      return
    }
    await persist()
  }

  const fieldError = (field) => validation.errorsByField[field] || ''
  const shownPeriodCount = preview.ok
    ? preview.periods.length
    : PERIOD_COUNT_OPTIONS.includes(Number(form.periodCount))
      ? Number(form.periodCount)
      : DEFAULT_TIMING.periodCount

  return (
    <>
      <Modal
        title={editing ? 'Edit timetable' : 'New timetable'}
        onClose={onClose}
        footer={
          <>
            <span className="dialog-summary" />
            <button type="button" className="button button-secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="button"
              onClick={save}
              disabled={busy || !validation.ok}
            >
              {busy ? 'Saving…' : editing ? 'Save changes' : 'Create timetable'}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <label className="form-field form-field-wide">
            <span>Title (created automatically)</span>
            <input
              type="text"
              className="input"
              value={generatedTitle}
              placeholder="Student Timetable 2026-2027 (Odd Semester)"
              readOnly
            />
            <span className="muted small">
              The title uses the academic year and the semester type.
            </span>
          </label>
          <label className="form-field">
            <span>Effective from</span>
            <input type="date" className="input" value={form.effective_from} onChange={update('effective_from')} />
          </label>
          <label className="form-field">
            <span>Academic year</span>
            <input
              type="text"
              className="input"
              value={form.academic_year}
              onChange={update('academic_year')}
              placeholder={suggestedYear || '2026-2027'}
              spellCheck={false}
              disabled={identityLocked}
            />
            {identityLocked ? (
              <span className="muted small">
                Locked because this timetable is published in production. Unpublish it first.
              </span>
            ) : (
              suggestedYear &&
              !form.academic_year.trim() && (
                <span className="muted small">
                  Suggested from the effective date: {suggestedYear}{' '}
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() =>
                      setForm((previous) => ({ ...previous, academic_year: suggestedYear }))
                    }
                  >
                    Use {suggestedYear}
                  </button>
                </span>
              )
            )}
          </label>
          <label className="form-field">
            <span>Semester type</span>
            <select
              className="input"
              value={form.semester_type}
              onChange={update('semester_type')}
              disabled={identityLocked}
            >
              <option value="">Select odd or even</option>
              <option value="ODD">Odd Semester (1, 3, 5, 7)</option>
              <option value="EVEN">Even Semester (2, 4, 6, 8)</option>
            </select>
            {identityLocked && (
              <span className="muted small">
                Locked because this timetable is published in production. Unpublish it first.
              </span>
            )}
          </label>
          <label className="form-field">
            <span>Coordinator</span>
            <input
              type="text"
              className="input"
              value={form.coordinator}
              onChange={update('coordinator')}
              placeholder="Ms. Kanchan"
            />
          </label>
          <label className="form-field">
            <span>Convener</span>
            <input
              type="text"
              className="input"
              value={form.convener}
              onChange={update('convener')}
              placeholder="Dr. Lalit Mohan Trivedi"
            />
          </label>
        </div>

        <section className="timing-section" aria-label="Timings">
          <h3>Timings</h3>
          <p className="muted small">
            Periods run P1 to P{shownPeriodCount} with lunch between P4 and P5.
          </p>

          <div className="timing-presets" role="group" aria-label="Timing presets">
            {TIMING_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="button button-secondary button-small"
                onClick={() => applyPreset(preset.timing)}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="form-grid timing-fields">
            <div className="form-field form-field-wide">
              <span>Number of periods per day</span>
              <div className="timing-quick" role="group" aria-label="Number of periods">
                {PERIOD_COUNT_OPTIONS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={
                      String(form.periodCount).trim() === String(value)
                        ? 'segment segment-active'
                        : 'segment'
                    }
                    aria-pressed={String(form.periodCount).trim() === String(value)}
                    onClick={() =>
                      setForm((previous) => ({ ...previous, periodCount: String(value) }))
                    }
                  >
                    {value} periods
                  </button>
                ))}
              </div>
              <span className="muted small">
                Choose between {MIN_PERIOD_COUNT} and {MAX_PERIOD_COUNT} periods. Lunch stays between P4 and P5.
              </span>
              {fieldError('periodCount') && (
                <span className="field-error">{fieldError('periodCount')}</span>
              )}
            </div>

            <label className="form-field">
              <span>First lecture starts at</span>
              <input
                type="time"
                className="input"
                value={form.startTime}
                onChange={update('startTime')}
                aria-invalid={Boolean(fieldError('startTime'))}
              />
              {fieldError('startTime') && <span className="field-error">{fieldError('startTime')}</span>}
            </label>

            <label className="form-field">
              <span>Lecture duration (minutes)</span>
              <input
                type="number"
                className="input"
                min="30"
                max="120"
                step="1"
                value={form.periodMinutes}
                onChange={update('periodMinutes')}
                aria-invalid={Boolean(fieldError('periodMinutes'))}
              />
              <div className="timing-quick" role="group" aria-label="Quick lecture durations">
                {[45, 50, 55, 60].map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={
                      String(form.periodMinutes).trim() === String(value)
                        ? 'segment segment-active'
                        : 'segment'
                    }
                    onClick={() =>
                      setForm((previous) => ({ ...previous, periodMinutes: String(value) }))
                    }
                  >
                    {value}
                  </button>
                ))}
              </div>
              {fieldError('periodMinutes') && (
                <span className="field-error">{fieldError('periodMinutes')}</span>
              )}
            </label>

            <label className="form-field">
              <span>Lunch duration (minutes)</span>
              <input
                type="number"
                className="input"
                min="15"
                max="120"
                step="1"
                value={form.lunchMinutes}
                onChange={update('lunchMinutes')}
                aria-invalid={Boolean(fieldError('lunchMinutes'))}
              />
              {fieldError('lunchMinutes') && (
                <span className="field-error">{fieldError('lunchMinutes')}</span>
              )}
            </label>
          </div>

          {fieldError('endTime') && <p className="form-error">{fieldError('endTime')}</p>}

          {preview.ok ? (
            <div className="timing-preview" aria-live="polite">
              <table className="timing-preview-table">
                <thead>
                  <tr>
                    <th scope="col">Period</th>
                    <th scope="col">Time</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row) => (
                    <tr key={row.key} className={row.isLunch ? 'timing-preview-lunch' : undefined}>
                      <th scope="row">{row.label}</th>
                      <td>{row.range}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="timing-preview-end">Day ends at {preview.dayEndsAt}</p>
            </div>
          ) : (
            <p className="muted small timing-preview-empty">
              Fix the errors above to see the period times.
            </p>
          )}
        </section>

        {error && <p className="form-error">{error}</p>}
      </Modal>

      {confirmOpen && (
        <ConfirmDialog
          title="Change timetable timings"
          message={timingConfirmMessage(validation.timing.periodCount)}
          confirmLabel="Save changes"
          busy={busy}
          error={error}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={persist}
        />
      )}
    </>
  )
}
