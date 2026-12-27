import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  buildHistoryQuery,
  formatHistoryTime,
  HISTORY_ACTION_OPTIONS,
  HISTORY_RESULT_OPTIONS,
  historyActionLabel,
  historyDetail,
  historyResultMeta
} from '../lib/publishHistoryUi'

const EMPTY_FILTERS = {
  search: '',
  action: 'all',
  result: 'all',
  environment: 'all',
  kind: 'all',
  from: '',
  to: ''
}

export default function PublishHistory() {
  const [filters, setFilters] = useState(EMPTY_FILTERS)
  const [data, setData] = useState({ entries: [], total: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const requestRef = useRef(0)

  const load = useCallback(async (activeFilters) => {
    const requestId = requestRef.current + 1
    requestRef.current = requestId
    setLoading(true)
    setError('')
    try {
      const response = await window.api.publish.history(
        buildHistoryQuery({ ...activeFilters, limit: 200 })
      )
      if (requestRef.current !== requestId) return
      if (response.ok) {
        setData({
          entries: response.data?.entries ?? [],
          total: response.data?.total ?? 0
        })
      } else {
        setError(response.error || 'Could not load publish history.')
      }
    } catch (failure) {
      if (requestRef.current !== requestId) return
      setError(failure?.message || 'Could not load publish history.')
    } finally {
      if (requestRef.current === requestId) setLoading(false)
    }
  }, [])

  useEffect(() => {
    load(filters)
  }, [filters, load])

  const activeFilterCount = useMemo(
    () => Object.keys(buildHistoryQuery(filters)).length,
    [filters]
  )

  function update(field, value) {
    setFilters((previous) => ({ ...previous, [field]: value }))
  }

  function clearFilters() {
    setFilters(EMPTY_FILTERS)
  }

  return (
    <div className="publish-page publish-history-page">
      <div className="page-heading">
        <div>
          <h1>Publish History</h1>
          <p className="muted">
            Every publish, unpublish and verify fix recorded on this computer, newest first.
          </p>
        </div>
        <div className="publish-heading-actions">
          <Link className="button button-secondary button-small" to="/publish">
            Back to Publish
          </Link>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => load(filters)}
            disabled={loading}
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      <div className="toolbar publish-toolbar">
        <input
          type="search"
          className="search-input"
          value={filters.search}
          onChange={(event) => update('search', event.target.value)}
          placeholder="Search schedule key, action, result or error"
          aria-label="Search publish history"
        />
        <label className="publish-filter">
          <span>Action</span>
          <select
            className="publish-select"
            value={filters.action}
            onChange={(event) => update('action', event.target.value)}
          >
            {HISTORY_ACTION_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="publish-filter">
          <span>Result</span>
          <select
            className="publish-select"
            value={filters.result}
            onChange={(event) => update('result', event.target.value)}
          >
            {HISTORY_RESULT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="publish-filter">
          <span>Environment</span>
          <select
            className="publish-select"
            value={filters.environment}
            onChange={(event) => update('environment', event.target.value)}
          >
            <option value="all">All environments</option>
            <option value="test">Test</option>
            <option value="production">Production</option>
          </select>
        </label>
        <label className="publish-filter">
          <span>Kind</span>
          <select
            className="publish-select"
            value={filters.kind}
            onChange={(event) => update('kind', event.target.value)}
          >
            <option value="all">All kinds</option>
            <option value="section">Section</option>
            <option value="teacher">Teacher</option>
          </select>
        </label>
        <label className="publish-filter">
          <span>From</span>
          <input
            type="date"
            className="publish-select"
            value={filters.from}
            onChange={(event) => update('from', event.target.value)}
          />
        </label>
        <label className="publish-filter">
          <span>To</span>
          <input
            type="date"
            className="publish-select"
            value={filters.to}
            onChange={(event) => update('to', event.target.value)}
          />
        </label>
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={clearFilters}
          disabled={activeFilterCount === 0}
        >
          Clear filters
        </button>
      </div>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <p className="muted small">
        Showing {data.entries.length} of {data.total} matching log entr
        {data.total === 1 ? 'y' : 'ies'}.
      </p>

      <div className="publish-table-wrap">
        <table className="publish-table publish-history-table">
          <caption className="publish-table-caption">Publish log history</caption>
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Action</th>
              <th scope="col">Result</th>
              <th scope="col">Kind</th>
              <th scope="col">Environment</th>
              <th scope="col">Schedule key</th>
              <th scope="col">Details</th>
            </tr>
          </thead>
          <tbody>
            {loading && data.entries.length === 0 ? (
              <tr>
                <td colSpan={7} className="table-empty">
                  Loading publish history…
                </td>
              </tr>
            ) : data.entries.length === 0 ? (
              <tr>
                <td colSpan={7} className="table-empty">
                  {activeFilterCount === 0
                    ? 'No publish actions have been recorded yet.'
                    : 'No log entries match these filters.'}
                </td>
              </tr>
            ) : (
              data.entries.map((entry) => {
                const meta = historyResultMeta(entry.result)
                const detail = historyDetail(entry)
                return (
                  <tr key={entry.id}>
                    <td title={entry.at}>{formatHistoryTime(entry.at)}</td>
                    <td>{historyActionLabel(entry.action)}</td>
                    <td>
                      <span className={`publish-chip publish-chip-${meta.tone}`}>
                        {meta.label}
                      </span>
                    </td>
                    <td>{entry.kind ?? '—'}</td>
                    <td>{entry.environment ?? '—'}</td>
                    <td>
                      <span className="publish-key">{entry.schedule_key ?? '—'}</span>
                    </td>
                    <td className="publish-history-detail">{detail || '—'}</td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
