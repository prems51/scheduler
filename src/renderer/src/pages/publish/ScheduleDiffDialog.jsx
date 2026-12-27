import Modal from '../../components/Modal'

function environmentLabel(environment) {
  return environment === 'production' ? 'Production' : 'Test'
}

function DayChanges({ day }) {
  const added = day.added ?? []
  const removed = day.removed ?? []
  const modified = day.modified ?? []
  return (
    <section className="publish-diff-day" aria-label={day.label}>
      <h3>
        {day.label}
        <span className="muted small">
          {' '}
          · {added.length} added · {removed.length} removed · {modified.length} changed
        </span>
      </h3>
      {added.length > 0 && (
        <div className="publish-diff-group">
          <span className="publish-chip publish-chip-success">Added</span>
          <ul>
            {added.map((entry, index) => (
              <li key={`added-${index}`}>{entry}</li>
            ))}
          </ul>
        </div>
      )}
      {removed.length > 0 && (
        <div className="publish-diff-group">
          <span className="publish-chip publish-chip-danger">Removed</span>
          <ul>
            {removed.map((entry, index) => (
              <li key={`removed-${index}`}>{entry}</li>
            ))}
          </ul>
        </div>
      )}
      {modified.length > 0 && (
        <div className="publish-diff-group">
          <span className="publish-chip publish-chip-warning">Changed</span>
          <ul>
            {modified.map((entry, index) => (
              <li key={`modified-${index}`}>
                <span className="publish-diff-before">{entry.before}</span>
                <span className="publish-diff-arrow"> → </span>
                <span className="publish-diff-after">{entry.after}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

export default function ScheduleDiffDialog({ preview, onClose }) {
  const data = preview.data
  return (
    <Modal
      title={`What changed — ${preview.title}`}
      onClose={onClose}
      wide
      footer={
        <>
          <span className="dialog-summary">
            {data?.available
              ? `Published rev ${data.published_meta?.revision ?? '—'}`
              : 'Read only'}
          </span>
          <button type="button" className="button" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      {preview.loading && <p className="muted">Loading changes…</p>}
      {preview.error && (
        <p className="form-error" role="alert">
          {preview.error}
        </p>
      )}
      {!preview.loading && !preview.error && data && (
        <>
          {!data.available ? (
            <p className="dialog-text">{data.message}</p>
          ) : (
            <>
              <div className="publish-confirm-meta">
                <span className={`publish-env-badge publish-env-badge-${data.environment ?? 'test'}`}>
                  Environment: {environmentLabel(data.environment)}
                </span>
                <span>
                  Published: {data.published_meta?.isPublished ? 'yes' : 'withdrawn'} · rev{' '}
                  {data.published_meta?.revision ?? '—'}
                </span>
                {data.draft_exists ? (
                  <span>Draft exists</span>
                ) : (
                  <span>Removed from draft</span>
                )}
              </div>

              {data.unchanged ? (
                <div className="empty-state empty-state-inline">
                  <p>No content changes. The draft matches the published version.</p>
                </div>
              ) : (
                <>
                  <p className="dialog-text">
                    {data.total} lecture change{data.total === 1 ? '' : 's'} against the published
                    version
                    {data.meta_changes?.length
                      ? ` and ${data.meta_changes.length} other field change${data.meta_changes.length === 1 ? '' : 's'}.`
                      : '.'}
                  </p>

                  {data.meta_changes?.length > 0 && (
                    <section className="publish-diff-meta" aria-label="Other field changes">
                      <h3>Other fields</h3>
                      <ul>
                        {data.meta_changes.map((change) => (
                          <li key={change.field}>
                            <strong>{change.field}:</strong>{' '}
                            <span className="publish-diff-before">{change.before}</span>
                            <span className="publish-diff-arrow"> → </span>
                            <span className="publish-diff-after">{change.after}</span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {(data.days ?? []).map((day) => (
                    <DayChanges key={day.day} day={day} />
                  ))}
                </>
              )}
            </>
          )}
        </>
      )}
    </Modal>
  )
}
