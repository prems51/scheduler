// publishHistoryUi.js — pure helpers for the Publish History page.

export const HISTORY_ACTION_OPTIONS = Object.freeze([
  { value: 'all', label: 'All actions' },
  { value: 'publish', label: 'Publish (single)' },
  { value: 'republish', label: 'Republish (single)' },
  { value: 'unpublish', label: 'Unpublish (single)' },
  { value: 'bulk', label: 'Bulk actions' },
  { value: 'verify_fix', label: 'Verify fixes' }
])

export const HISTORY_RESULT_OPTIONS = Object.freeze([
  { value: 'all', label: 'All results' },
  { value: 'published', label: 'Published' },
  { value: 'republished', label: 'Republished' },
  { value: 'unpublished', label: 'Unpublished' },
  { value: 'skipped', label: 'Skipped' },
  { value: 'failed', label: 'Failed' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'needs_confirmation', label: 'Needs confirmation' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'adopted', label: 'Adopted from server' },
  { value: 'forgotten', label: 'Local record cleared' }
])

const RESULT_META = {
  published: { label: 'Published', tone: 'success' },
  republished: { label: 'Republished', tone: 'success' },
  unpublished: { label: 'Unpublished', tone: 'success' },
  skipped: { label: 'Skipped', tone: 'muted' },
  failed: { label: 'Failed', tone: 'danger' },
  blocked: { label: 'Blocked', tone: 'danger' },
  needs_confirmation: { label: 'Needs confirmation', tone: 'warning' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  adopted: { label: 'Adopted from server', tone: 'success' },
  forgotten: { label: 'Local record cleared', tone: 'muted' }
}

const ACTION_LABELS = {
  publish: 'Publish',
  republish: 'Republish',
  unpublish: 'Unpublish',
  publish_bulk: 'Publish (bulk)',
  republish_bulk: 'Republish (bulk)',
  unpublish_bulk: 'Unpublish (bulk)',
  verify_fix: 'Verify fix'
}

export function historyResultMeta(result) {
  const meta = RESULT_META[result]
  return {
    key: result ?? 'unknown',
    label: meta?.label ?? String(result ?? 'Unknown'),
    tone: meta?.tone ?? 'neutral'
  }
}

export function historyActionLabel(action) {
  return ACTION_LABELS[action] ?? String(action ?? '—')
}

/** Turns the page filter state into the IPC history query. */
export function buildHistoryQuery(filters = {}) {
  const query = {}
  const action = String(filters.action ?? 'all').trim()
  if (action && action !== 'all') query.action = action
  const result = String(filters.result ?? 'all').trim()
  if (result && result !== 'all') query.result = result
  const environment = String(filters.environment ?? 'all').trim()
  if (environment && environment !== 'all') query.environment = environment
  const kind = String(filters.kind ?? 'all').trim()
  if (kind && kind !== 'all') query.kind = kind
  const search = String(filters.search ?? '').trim()
  if (search) query.search = search
  const from = String(filters.from ?? '').trim()
  if (from) query.from = from
  const to = String(filters.to ?? '').trim()
  if (to) query.to = to
  const limit = Number(filters.limit)
  if (Number.isInteger(limit) && limit > 0) query.limit = limit
  return query
}

/** One-line detail text for a history row. */
export function historyDetail(entry) {
  if (!entry) return ''
  const parts = []
  if (entry.environment) parts.push(entry.environment)
  if (entry.kind) parts.push(entry.kind)
  if (entry.revision !== null && entry.revision !== undefined) {
    parts.push(`revision ${entry.revision}`)
  }
  if (entry.reason) parts.push(entry.reason)
  if (entry.detail?.fix) parts.push(`fix: ${entry.detail.fix}`)
  if (entry.error) parts.push(entry.error)
  if (entry.detail?.total !== undefined) parts.push(`${entry.detail.total} item(s)`)
  if (entry.detail?.error_count) parts.push(`${entry.detail.error_count} error(s)`)
  if (entry.detail?.warning_count) parts.push(`${entry.detail.warning_count} warning(s)`)
  return parts.join(' · ')
}

export function formatHistoryTime(at) {
  if (!at) return '—'
  const text = String(at)
  const isoLike = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)
    ? `${text.replace(' ', 'T')}Z`
    : text
  const date = new Date(isoLike)
  if (Number.isNaN(date.getTime())) return text
  return date.toLocaleString()
}
