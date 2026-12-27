import Modal from '../../components/Modal'

const RESULT_META = {
  published: { label: 'Published', tone: 'success' },
  republished: { label: 'Republished', tone: 'success' },
  unpublished: { label: 'Unpublished', tone: 'success' },
  skipped: { label: 'Skipped', tone: 'muted' },
  failed: { label: 'Failed', tone: 'danger' },
  blocked: { label: 'Blocked', tone: 'danger' },
  needs_confirmation: { label: 'Needs confirmation', tone: 'warning' },
  cancelled: { label: 'Cancelled', tone: 'neutral' }
}

function environmentLabel(environment) {
  return environment === 'production' ? 'Production' : 'Test'
}

export default function OperationProgressDialog({ job, onCancel, onClose }) {
  const running = job.status === 'running'
  const percent = job.total > 0 ? Math.round((job.completed / job.total) * 100) : 0

  return (
    <Modal
      title={running ? `${job.label} — in progress` : `${job.label} — results`}
      onClose={running ? onCancel : onClose}
      wide
      footer={
        running ? (
          <>
            <span className="dialog-summary">
              {job.completed} of {job.total} completed
            </span>
            <button
              type="button"
              className="button button-secondary"
              onClick={onCancel}
              disabled={job.cancelling}
            >
              {job.cancelling ? 'Cancelling…' : 'Cancel remaining'}
            </button>
          </>
        ) : (
          <>
            <span className="dialog-summary">
              {job.completed} of {job.total} completed
              {job.cancelled ? ' · cancelled' : ''}
            </span>
            <button type="button" className="button" onClick={onClose}>
              Close
            </button>
          </>
        )
      }
    >
      <div className="publish-confirm-meta">
        <span className={`publish-env-badge publish-env-badge-${job.environment}`}>
          Environment: {environmentLabel(job.environment)}
        </span>
        <span>
          {job.completed} of {job.total} completed
        </span>
      </div>

      <div
        className="publish-progress"
        role="progressbar"
        aria-label={`${job.label} progress`}
        aria-valuemin={0}
        aria-valuemax={job.total}
        aria-valuenow={job.completed}
      >
        <span className="publish-progress-fill" style={{ width: `${percent}%` }} />
      </div>
      <p className="muted small" role="status">
        {running
          ? `Working on ${job.total} item${job.total === 1 ? '' : 's'}…`
          : job.cancelled
            ? 'Cancelled. Items that were already running finished; the rest did not start.'
            : 'Done.'}
      </p>

      <ul className="publish-result-list" aria-label="Per-item results">
        {job.items.map((item, index) => {
          const result = job.results[index]
          const meta = result ? RESULT_META[result.result] ?? { label: result.result, tone: 'neutral' } : null
          return (
            <li key={item.key} className="publish-result-item">
              <div>
                <strong>{item.label}</strong>
                <span className="muted small"> · {item.kind}</span>
                {result?.error && <span className="publish-result-error">{result.error}</span>}
              </div>
              {meta ? (
                <span
                  className={`publish-chip publish-chip-${meta.tone}`}
                  title={result?.error || undefined}
                >
                  {meta.label}
                </span>
              ) : (
                <span className="publish-chip publish-chip-neutral">Waiting…</span>
              )}
            </li>
          )
        })}
      </ul>
    </Modal>
  )
}
