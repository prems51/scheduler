import { useState } from 'react'
import Modal from '../../components/Modal'

function environmentLabel(environment) {
  return environment === 'production' ? 'Production' : 'Test'
}

export default function VerifyDialog({ report, error, environment, onFix, onClose }) {
  const [busyKey, setBusyKey] = useState('')
  const [fixError, setFixError] = useState('')

  async function applyFix(entry, fix) {
    const key = `${entry.kind}:${entry.schedule_key}:${fix.action}`
    setBusyKey(key)
    setFixError('')
    try {
      const response = await onFix(entry, fix)
      if (response && response.ok === false) {
        setFixError(response.error || 'The fix failed. Try again.')
      }
    } catch (failure) {
      setFixError(failure?.message || 'The fix failed. Try again.')
    } finally {
      setBusyKey('')
    }
  }

  const entries = report?.entries ?? []

  return (
    <Modal
      title="Verify with server"
      onClose={onClose}
      wide
      footer={
        <>
          <span className="dialog-summary">
            Environment: {environmentLabel(environment)}
            {report ? ` · ${report.checked} key(s) checked` : ''}
          </span>
          <button type="button" className="button" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <div className="publish-confirm-meta">
        <span className={`publish-env-badge publish-env-badge-${environment}`}>
          Environment: {environmentLabel(environment)}
        </span>
        {report && (
          <span>
            {report.drift_count === 0
              ? 'No drift found'
              : `${report.drift_count} drift item${report.drift_count === 1 ? '' : 's'}`}
          </span>
        )}
      </div>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {fixError && (
        <p className="form-error" role="alert">
          {fixError}
        </p>
      )}

      {!error && report && entries.length === 0 && (
        <div className="empty-state empty-state-inline">
          <p>Local records match the server for this college and year.</p>
        </div>
      )}

      {!error && entries.length > 0 && (
        <>
          <p className="dialog-text">
            Compare the server documents with the local publish records. Each fix is safe: nothing
            is deleted on the server.
          </p>
          <ul className="publish-verify-list">
            {entries.map((entry) => {
              const rowKey = `${entry.kind}:${entry.schedule_key}`
              return (
                <li key={rowKey} className="publish-verify-item">
                  <div className="publish-verify-head">
                    <div>
                      <strong>{entry.label ?? entry.schedule_key}</strong>
                      <span className="publish-key muted small"> {entry.schedule_key}</span>
                    </div>
                    <span className={`publish-chip publish-chip-${entry.tone ?? 'neutral'}`}>
                      {entry.issue_label}
                    </span>
                  </div>
                  <p className="muted small">{entry.issue_description}</p>
                  <div className="publish-verify-meta">
                    <span className="muted small">
                      Kind: <strong>{entry.kind}</strong>
                    </span>
                    {entry.local ? (
                      <span className="muted small">
                        Local: <strong>{entry.local.status}</strong>, rev{' '}
                        <strong>{entry.local.revision}</strong>, hash{' '}
                        <code>{String(entry.local.content_hash ?? '—').slice(0, 12)}</code>
                      </span>
                    ) : (
                      <span className="muted small">Local: not tracked</span>
                    )}
                    {entry.server ? (
                      <span className="muted small">
                        Server: <strong>{entry.server.isPublished ? 'published' : 'withdrawn'}</strong>
                        , rev <strong>{entry.server.revision}</strong>, hash{' '}
                        <code>{String(entry.server.contentHash ?? '—').slice(0, 12)}</code>
                      </span>
                    ) : (
                      <span className="muted small">Server: no document</span>
                    )}
                  </div>
                  <div className="publish-verify-fixes">
                    {(entry.fixes ?? []).map((fix) => {
                      const key = `${rowKey}:${fix.action}`
                      return (
                        <button
                          key={key}
                          type="button"
                          className="button button-secondary button-small"
                          onClick={() => applyFix(entry, fix)}
                          disabled={Boolean(busyKey)}
                        >
                          {busyKey === key ? 'Applying…' : fix.label}
                        </button>
                      )
                    })}
                  </div>
                </li>
              )
            })}
          </ul>
        </>
      )}
      {!error && !report && <p className="muted">Verifying…</p>}
      {report && (
        <p className="muted small">
          College: <strong>{report.college_code ?? 'not set'}</strong> · Academic year:{' '}
          <strong>{report.academic_year ?? 'not set'}</strong>. Unknown server documents are only
          listed for this college and year.
        </p>
      )}
    </Modal>
  )
}
