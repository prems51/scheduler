import { useEffect, useState } from 'react'
import Modal from '../../components/Modal'

/** Bulk "set course/branch for all sections" of the active timetable. */
export default function CourseBranchDialog({ timetableId, timetableTitle, onClose, onSaved }) {
  const [form, setForm] = useState({ course: '', branch: '' })
  const [options, setOptions] = useState({ courses: [], branches: [] })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    async function loadOptions() {
      try {
        const response = await window.api.identity.options()
        if (!cancelled && response.ok) setOptions(response.data)
      } catch {
        // Autocomplete is optional; typing still works.
      }
    }
    loadOptions()
    return () => {
      cancelled = true
    }
  }, [])

  const update = (key) => (event) =>
    setForm((previous) => ({ ...previous, [key]: event.target.value }))

  async function save() {
    setBusy(true)
    setError('')
    try {
      const response = await window.api.identity.setCourseBranchForAll(timetableId, {
        course: form.course.trim() || null,
        branch: form.branch.trim() || null
      })
      if (!response.ok) {
        setError(response.error)
        return
      }
      onSaved(response.data)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Set course/branch for all sections"
      onClose={onClose}
      footer={
        <>
          <span className="dialog-summary" />
          <button type="button" className="button button-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="button" onClick={save} disabled={busy}>
            {busy ? 'Saving…' : 'Set for all sections'}
          </button>
        </>
      }
    >
      <p className="muted small">
        Applies to every section of &quot;{timetableTitle}&quot;. Existing values in other
        timetables are offered as suggestions.
      </p>
      <div className="form-grid">
        <label className="form-field">
          <span>Course</span>
          <input
            type="text"
            className="input"
            list="bulk-course-options"
            value={form.course}
            onChange={update('course')}
            placeholder="B.Tech"
            spellCheck={false}
          />
          <datalist id="bulk-course-options">
            {options.courses.map((course) => (
              <option key={course} value={course} />
            ))}
          </datalist>
        </label>
        <label className="form-field">
          <span>Branch</span>
          <input
            type="text"
            className="input"
            list="bulk-branch-options"
            value={form.branch}
            onChange={update('branch')}
            placeholder="CSE"
            spellCheck={false}
          />
          <datalist id="bulk-branch-options">
            {options.branches.map((branch) => (
              <option key={branch} value={branch} />
            ))}
          </datalist>
        </label>
      </div>
      {error && <p className="form-error">{error}</p>}
    </Modal>
  )
}
