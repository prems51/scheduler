import { useState } from 'react'
import Modal from '../../components/Modal'
import { rowChips, rowKey } from '../../lib/publishUi'

function environmentLabel(environment) {
  return environment === 'production' ? 'Production' : 'Test'
}

export default function AffectedTeachersDialog({ offer, onCancel, onConfirm }) {
  const teachers = offer.teachers ?? []
  const [selected, setSelected] = useState(() => new Set(teachers.map((teacher) => rowKey(teacher))))
  const [productionChecked, setProductionChecked] = useState(false)
  const [warningChecked, setWarningChecked] = useState(false)

  const isProduction = offer.environment === 'production'
  const selectedTeachers = teachers.filter((teacher) => selected.has(rowKey(teacher)))
  const warnings = selectedTeachers.flatMap((teacher) =>
    (teacher.warnings ?? []).map((warning) => ({
      key: rowKey(teacher),
      label: teacher.label ?? teacher.schedule_key,
      message: warning.message ?? warning.code ?? 'Warning'
    }))
  )
  const needsWarningConfirm = warnings.length > 0
  const canConfirm =
    selectedTeachers.length > 0 &&
    (!isProduction || productionChecked) &&
    (!needsWarningConfirm || warningChecked)

  function toggle(key, checked) {
    setSelected((previous) => {
      const next = new Set(previous)
      if (checked) next.add(key)
      else next.delete(key)
      return next
    })
  }

  function selectAll(checked) {
    setSelected(checked ? new Set(teachers.map((teacher) => rowKey(teacher))) : new Set())
  }

  return (
    <Modal
      title="Publish affected teachers?"
      onClose={onCancel}
      footer={
        <>
          <span className="dialog-summary">{selectedTeachers.length} teacher(s) selected</span>
          <button type="button" className="button button-secondary" onClick={onCancel}>
            Skip for now
          </button>
          <button
            type="button"
            className={isProduction ? 'button button-danger' : 'button'}
            onClick={() =>
              onConfirm(selectedTeachers, {
                confirmWarnings: needsWarningConfirm ? warningChecked : false
              })
            }
            disabled={!canConfirm}
          >
            Publish selected teachers
          </button>
        </>
      }
    >
      <p className="dialog-text">
        Publishing the section changed the schedules of these teachers. All are checked by default.
        Clear any teacher you do not want to publish now.
      </p>
      <div className="publish-confirm-meta">
        <span className={`publish-env-badge publish-env-badge-${offer.environment}`}>
          Environment: {environmentLabel(offer.environment)}
        </span>
        <span>
          {selectedTeachers.length} of {teachers.length} selected
        </span>
      </div>

      <div className="settings-actions">
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={() => selectAll(true)}
          disabled={selectedTeachers.length === teachers.length}
        >
          Select all
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={() => selectAll(false)}
          disabled={selectedTeachers.length === 0}
        >
          Clear all
        </button>
      </div>

      <ul className="publish-affected-list">
        {teachers.map((teacher) => {
          const key = rowKey(teacher)
          return (
            <li key={key} className="publish-affected-item">
              <input
                id={`affected-${key}`}
                type="checkbox"
                checked={selected.has(key)}
                onChange={(event) => toggle(key, event.target.checked)}
              />
              <label htmlFor={`affected-${key}`} className="publish-affected-main">
                <strong>{teacher.label ?? teacher.schedule_key}</strong>
                <span className="publish-chip-row">
                  {rowChips(teacher).map((chip) => (
                    <span
                      key={chip.key}
                      className={`publish-chip publish-chip-${chip.tone}`}
                    >
                      {chip.label}
                    </span>
                  ))}
                </span>
              </label>
            </li>
          )
        })}
      </ul>

      {needsWarningConfirm && (
        <fieldset className="publish-confirm-warning">
          <legend>Warnings ({warnings.length})</legend>
          <ul>
            {warnings.slice(0, 6).map((warning, index) => (
              <li key={`${warning.key}-${index}`}>
                <strong>{warning.label}:</strong> {warning.message}
              </li>
            ))}
          </ul>
          <label className="publish-checkbox-label">
            <input
              type="checkbox"
              checked={warningChecked}
              onChange={(event) => setWarningChecked(event.target.checked)}
            />
            <span>I understand these warnings and want to continue.</span>
          </label>
        </fieldset>
      )}

      {isProduction && (
        <fieldset className="publish-confirm-production">
          <legend>Production confirmation</legend>
          <p>
            These teachers will be published to <strong>PRODUCTION</strong>.
          </p>
          <label className="publish-checkbox-label">
            <input
              type="checkbox"
              checked={productionChecked}
              onChange={(event) => setProductionChecked(event.target.checked)}
            />
            <span>I confirm publishing these teachers to production.</span>
          </label>
        </fieldset>
      )}
    </Modal>
  )
}
