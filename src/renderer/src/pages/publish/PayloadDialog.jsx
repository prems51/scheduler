import Modal from '../../components/Modal'

export default function PayloadDialog({ preview, onClose }) {
  const data = preview.data
  return (
    <Modal
      title={`Payload preview — ${preview.title}`}
      onClose={onClose}
      wide
      footer={
        <>
          <span className="dialog-summary">Read-only JSON</span>
          <button type="button" className="button" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      {preview.loading && <p className="muted">Loading payload…</p>}
      {preview.error && <p className="form-error">{preview.error}</p>}
      {!preview.loading && !preview.error && data && (
        <>
          {!data.found ? (
            <p className="dialog-text">{data.message ?? 'This schedule is not in the draft.'}</p>
          ) : (
            <>
              <p className="muted small">
                Current draft payload for <strong>{data.schedule_key}</strong>
                {data.content_hash ? ` · hash ${data.content_hash}` : ''}
              </p>
              <pre className="publish-json" tabIndex={0} aria-label="Payload JSON preview">
                {JSON.stringify(data.payload, null, 2)}
              </pre>
            </>
          )}
        </>
      )}
    </Modal>
  )
}
