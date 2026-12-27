import { useEffect, useState } from 'react'
import Modal from '../../components/Modal'
import { rowKey } from '../../lib/publishUi'

const ACTION_LABELS = {
  publish: 'Publish',
  republish: 'Republish',
  unpublish: 'Unpublish'
}

function environmentLabel(environment) {
  return environment === 'production' ? 'Production' : 'Test'
}

export default function PublishConfirmDialog({ request, onCancel, onConfirm }) {
  const [productionChecked, setProductionChecked] = useState(false)
  const [warningChecked, setWarningChecked] = useState(false)

  useEffect(() => {
    setProductionChecked(false)
    setWarningChecked(false)
  }, [request])

  const isProduction = request.environment === 'production'
  const warnings = request.warnings ?? []
  const needsWarningConfirm = warnings.length > 0
  const canConfirm =
    (!isProduction || productionChecked) && (!needsWarningConfirm || warningChecked)

  return (
    <Modal
      title={request.title}
      onClose={onCancel}
      footer={
        <>
          <span className="dialog-summary">{request.items.length} item(s)</span>
          <button type="button" className="button button-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className={isProduction ? 'button button-danger' : 'button'}
            onClick={() =>
              onConfirm({
                confirmWarnings: needsWarningConfirm ? warningChecked : false
              })
            }
            disabled={!canConfirm}
          >
            {request.confirmLabel ?? 'Confirm'}
          </button>
        </>
      }
    >
      <p className="dialog-text">{request.message}</p>
      <div className="publish-confirm-meta">
        <span className={`publish-env-badge publish-env-badge-${request.environment}`}>
          Environment: {environmentLabel(request.environment)}
        </span>
        <span>
          {request.items.length} item{request.items.length === 1 ? '' : 's'}
        </span>
      </div>

      {request.items.length > 0 && (
        <ul className="publish-confirm-list">
          {request.items.slice(0, 12).map(({ row, action }) => (
            <li key={`${rowKey(row)}:${action}`}>
              <strong>{row.label ?? row.schedule_key}</strong> —{' '}
              {ACTION_LABELS[action] ?? action}
            </li>
          ))}
          {request.items.length > 12 && (
            <li>…and {request.items.length - 12} more.</li>
          )}
        </ul>
      )}

      {needsWarningConfirm && (
        <fieldset className="publish-confirm-warning">
          <legend>Warnings ({warnings.length})</legend>
          <ul>
            {warnings.slice(0, 8).map((warning, index) => (
              <li key={`${warning.key}-${index}`}>
                <strong>{warning.label}:</strong> {warning.message}
              </li>
            ))}
            {warnings.length > 8 && <li>…and {warnings.length - 8} more warnings.</li>}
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
            This action changes <strong>PRODUCTION</strong> data. Check the environment badge and
            the item list before you continue.
          </p>
          <label className="publish-checkbox-label">
            <input
              type="checkbox"
              checked={productionChecked}
              onChange={(event) => setProductionChecked(event.target.checked)}
            />
            <span>I confirm this action on the production environment.</span>
          </label>
        </fieldset>
      )}
    </Modal>
  )
}
