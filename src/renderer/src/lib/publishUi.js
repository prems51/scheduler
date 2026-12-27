// publishUi.js — pure Publish page helpers: filters, sorting, selection,
// status chips and row action state. No React and no Electron, so the page
// logic is unit-tested directly.

export const PUBLISH_STATUS_OPTIONS = Object.freeze([
  { value: 'all', label: 'All statuses' },
  { value: 'not_published', label: 'Not published' },
  { value: 'published', label: 'Published' },
  { value: 'changes_pending', label: 'Changes pending' },
  { value: 'unpublished', label: 'Unpublished' },
  { value: 'removed_from_draft', label: 'Removed from draft' },
  { value: 'failed', label: 'Failed' },
  { value: 'blocked', label: 'Blocked' }
])

export const PUBLISH_STATUS_META = Object.freeze({
  not_published: { label: 'Not published', tone: 'neutral' },
  published: { label: 'Published', tone: 'success' },
  changes_pending: { label: 'Changes pending', tone: 'warning' },
  unpublished: { label: 'Unpublished', tone: 'muted' },
  removed_from_draft: { label: 'Removed from draft', tone: 'danger' }
})

function selectionSet(selected) {
  if (selected instanceof Set) return selected
  return new Set(selected ?? [])
}

export function statusChip(statusOrEntry) {
  const status =
    typeof statusOrEntry === 'string' ? statusOrEntry : statusOrEntry?.status
  const meta = PUBLISH_STATUS_META[status]
  return {
    key: status ?? 'unknown',
    label: meta?.label ?? String(status ?? 'Unknown'),
    tone: meta?.tone ?? 'neutral'
  }
}

/** Status chip plus overlay flags Failed and Blocked. */
export function rowChips(entry) {
  const chips = [{ ...statusChip(entry?.status), overlay: false }]
  if (entry?.failed) {
    chips.push({ key: 'failed', label: 'Failed', tone: 'danger', overlay: true })
  }
  if (entry?.blocked) {
    chips.push({ key: 'blocked', label: 'Blocked', tone: 'danger', overlay: true })
  }
  return chips
}

export function rowKey(row) {
  if (row?.schedule_key) return `${row.kind}:${row.schedule_key}`
  return `${row?.kind ?? 'row'}:${row?.section_id ?? row?.teacher_id ?? row?.label ?? ''}`
}

function issueCountOf(row) {
  if (Number.isFinite(Number(row?.issue_count))) return Number(row.issue_count)
  return (row?.errors?.length ?? 0) + (row?.warnings?.length ?? 0)
}

export function rowNeedsAttention(row) {
  return Boolean(
    row &&
      (row.status === 'changes_pending' ||
        row.failed ||
        row.status === 'removed_from_draft' ||
        row.blocked)
  )
}

export function matchesStatusFilter(row, filter) {
  const value = String(filter ?? 'all')
  if (value === 'all') return true
  if (value === 'failed') return Boolean(row?.failed)
  if (value === 'blocked') return Boolean(row?.blocked)
  if (value === 'needs_attention') return rowNeedsAttention(row)
  return row?.status === value
}

function compareValues(left, right, sortBy) {
  if (sortBy === 'revision') {
    return (Number(left.revision) || 0) - (Number(right.revision) || 0)
  }
  if (sortBy === 'issues') {
    return issueCountOf(left) - issueCountOf(right)
  }
  if (sortBy === 'published_at') {
    const a = left.published_at ? Date.parse(left.published_at) : 0
    const b = right.published_at ? Date.parse(right.published_at) : 0
    return (Number.isNaN(a) ? 0 : a) - (Number.isNaN(b) ? 0 : b)
  }
  if (sortBy === 'semester') {
    const semester =
      (Number(left.semester) || 0) - (Number(right.semester) || 0)
    if (semester !== 0) return semester
  }
  if (sortBy === 'status') {
    const a = statusChip(left.status).label
    const b = statusChip(right.status).label
    return a.localeCompare(b)
  }
  const a = String(left.label ?? left.schedule_key ?? '').toLowerCase()
  const b = String(right.label ?? right.schedule_key ?? '').toLowerCase()
  return a.localeCompare(b)
}

export function filterPublishRows(
  rows,
  { search = '', status = 'all', semester = 'all', sortBy = 'label', sortDir = 'asc' } = {}
) {
  const needle = String(search ?? '').trim().toLowerCase()
  const filtered = (rows ?? []).filter((row) => {
    if (!matchesStatusFilter(row, status)) return false
    if (
      semester !== 'all' &&
      semester !== null &&
      semester !== undefined &&
      semester !== '' &&
      Number(row.semester) !== Number(semester)
    ) {
      return false
    }
    if (!needle) return true
    const haystack = [row.label, row.schedule_key, row.last_error]
      .map((value) => String(value ?? ''))
      .join(' ')
      .toLowerCase()
    return haystack.includes(needle)
  })
  const direction = sortDir === 'desc' ? -1 : 1
  return [...filtered].sort((left, right) => {
    const compared = compareValues(left, right, sortBy)
    if (compared !== 0) return compared * direction
    return rowKey(left).localeCompare(rowKey(right))
  })
}

export function semesterOptionsFromRows(rows) {
  const values = new Set()
  for (const row of rows ?? []) {
    if (row?.semester !== null && row?.semester !== undefined && row?.semester !== '') {
      const semester = Number(row.semester)
      if (Number.isInteger(semester)) values.add(semester)
    }
  }
  return [...values].sort((left, right) => left - right)
}

export function toggleSelection(selected, key, checked) {
  const next = new Set(selectionSet(selected))
  if (checked) next.add(key)
  else next.delete(key)
  return next
}

export function toggleSelectAll(selected, visibleKeys, checked) {
  const next = new Set(selectionSet(selected))
  for (const key of visibleKeys ?? []) {
    if (checked) next.add(key)
    else next.delete(key)
  }
  return next
}

export function allVisibleSelected(selected, visibleKeys) {
  if (!visibleKeys?.length) return false
  const set = selectionSet(selected)
  return visibleKeys.every((key) => set.has(key))
}

export function selectedRowsFrom(rows, selected) {
  const set = selectionSet(selected)
  return (rows ?? []).filter((row) => set.has(rowKey(row)))
}

export function statusCountsForKind(entries, kind) {
  const counts = {
    total: 0,
    not_published: 0,
    published: 0,
    changes_pending: 0,
    unpublished: 0,
    removed_from_draft: 0,
    failed: 0,
    blocked: 0
  }
  for (const entry of entries ?? []) {
    if (kind && entry?.kind !== kind) continue
    counts.total += 1
    if (Object.prototype.hasOwnProperty.call(counts, entry?.status)) {
      counts[entry.status] += 1
    }
    if (entry?.failed) counts.failed += 1
    if (entry?.blocked) counts.blocked += 1
  }
  return counts
}

export function needsAttention(entries) {
  return (entries ?? [])
    .filter(rowNeedsAttention)
    .sort((left, right) => {
      const rank = (entry) => (entry.kind === 'section' ? 0 : 1)
      if (rank(left) !== rank(right)) return rank(left) - rank(right)
      return rowKey(left).localeCompare(rowKey(right))
    })
}

export function canPublishRow(row) {
  const errors = Array.isArray(row?.errors) ? row.errors : []
  if (row?.blocked || errors.length > 0) {
    return {
      canPublish: false,
      action: null,
      label: 'Blocked',
      reason: errors[0]?.message || 'Fix validation errors before publishing.'
    }
  }
  if (row?.status === 'removed_from_draft') {
    return {
      canPublish: false,
      action: null,
      label: 'Publish',
      reason: 'This schedule is no longer in the draft.'
    }
  }
  if (row?.status === 'unpublished') {
    return { canPublish: true, action: 'republish', label: 'Republish', reason: '' }
  }
  if (row?.status === 'changes_pending') {
    return { canPublish: true, action: 'publish', label: 'Publish changes', reason: '' }
  }
  if (row?.status === 'not_published') {
    return { canPublish: true, action: 'publish', label: 'Publish', reason: '' }
  }
  return {
    canPublish: false,
    action: null,
    label: 'Publish',
    reason: 'Already published.'
  }
}

export function canUnpublishRow(row) {
  return ['published', 'changes_pending', 'removed_from_draft'].includes(row?.status)
}

export function retryActionForRow(row) {
  if (!row?.failed) {
    return { canRetry: false, action: null, label: 'Retry', reason: '' }
  }
  const errors = Array.isArray(row?.errors) ? row.errors : []
  if (row?.blocked || errors.length > 0) {
    return {
      canRetry: false,
      action: null,
      label: 'Retry',
      reason: errors[0]?.message || 'Fix validation errors before publishing.'
    }
  }
  if (row.status === 'unpublished') {
    return { canRetry: true, action: 'republish', label: 'Retry republish', reason: '' }
  }
  if (row.status === 'removed_from_draft') {
    return { canRetry: true, action: 'unpublish', label: 'Retry unpublish', reason: '' }
  }
  return {
    canRetry: true,
    action: 'publish',
    label: row.status === 'changes_pending' ? 'Retry publish changes' : 'Retry publish',
    reason: ''
  }
}

/**
 * Teacher schedules that are now changes_pending and include at least one of
 * the given section ids. Used after a section is published to offer the
 * affected teachers (checked by default in the dialog).
 */
export function affectedTeachersForSections(statuses, sectionIds) {
  const wanted = new Set((sectionIds ?? []).map(Number).filter(Number.isFinite))
  if (wanted.size === 0) return []
  return (statuses ?? [])
    .filter((entry) => {
      if (entry?.kind !== 'teacher') return false
      if (entry.status !== 'changes_pending') return false
      if (entry.blocked) return false
      const ids = Array.isArray(entry.section_ids) ? entry.section_ids.map(Number) : []
      return ids.some((id) => wanted.has(id))
    })
    .sort((left, right) => String(left.label ?? '').localeCompare(String(right.label ?? '')))
}

export function formatTimestamp(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString()
}
