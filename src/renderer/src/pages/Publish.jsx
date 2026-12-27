import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useActiveTimetable } from '../context/ActiveTimetableContext'
import { useToast } from '../context/ToastContext'
import {
  affectedTeachersForSections,
  allVisibleSelected,
  canPublishRow,
  canUnpublishRow,
  filterPublishRows,
  formatTimestamp,
  needsAttention,
  PUBLISH_STATUS_OPTIONS,
  retryActionForRow,
  rowChips,
  rowKey,
  selectedRowsFrom,
  semesterOptionsFromRows,
  statusChip,
  statusCountsForKind,
  toggleSelectAll,
  toggleSelection
} from '../lib/publishUi'
import AffectedTeachersDialog from './publish/AffectedTeachersDialog'
import OperationProgressDialog from './publish/OperationProgressDialog'
import PayloadDialog from './publish/PayloadDialog'
import PublishConfirmDialog from './publish/PublishConfirmDialog'
import ScheduleDiffDialog from './publish/ScheduleDiffDialog'
import VerifyDialog from './publish/VerifyDialog'

const TABS = [
  { value: 'summary', label: 'Summary' },
  { value: 'sections', label: 'Sections' },
  { value: 'teachers', label: 'Teachers' }
]

const COUNT_STATUSES = [
  'published',
  'changes_pending',
  'not_published',
  'unpublished',
  'removed_from_draft'
]

const SORT_COLUMNS = [
  { key: 'label', label: 'Name' },
  { key: 'status', label: 'Status' },
  { key: 'revision', label: 'Revision' },
  { key: 'published_at', label: 'Last published' },
  { key: 'issues', label: 'Issues' }
]

function environmentLabel(environment) {
  return environment === 'production' ? 'Production' : 'Test'
}

function publishButtonLabel(row) {
  if (row.status === 'unpublished') return 'Republish'
  if (row.status === 'changes_pending') return 'Publish changes'
  return 'Publish'
}

function issueCountOf(row) {
  if (Number.isFinite(Number(row?.issue_count))) return Number(row.issue_count)
  return (row?.errors?.length ?? 0) + (row?.warnings?.length ?? 0)
}

function attentionReason(entry) {
  if (entry.last_error) return entry.last_error
  if (entry.errors?.[0]?.message) return entry.errors[0].message
  if (entry.status === 'changes_pending') return 'The draft changed since the last publish.'
  if (entry.status === 'removed_from_draft') {
    return 'Published on the server, but no longer in the draft.'
  }
  if (entry.blocked) return 'Fix validation errors before publishing.'
  return ''
}

function decorateResult(result, item) {
  return {
    ...result,
    kind: result?.kind ?? item.row.kind,
    schedule_key: result?.schedule_key ?? item.row.schedule_key,
    action: result?.action ?? item.action,
    label: item.row.label ?? item.row.schedule_key,
    result: result?.result ?? 'failed'
  }
}

function StatusCountsCard({ title, description, counts }) {
  return (
    <section className="publish-panel" aria-label={`${title} publish counts`}>
      <h2>{title}</h2>
      <p className="muted small">{description}</p>
      <ul className="publish-count-list">
        {COUNT_STATUSES.map((status) => {
          const chip = statusChip(status)
          return (
            <li key={status}>
              <span className={`publish-chip publish-chip-${chip.tone}`}>{chip.label}</span>
              <span className="publish-count-value">{counts[status] ?? 0}</span>
            </li>
          )
        })}
      </ul>
      <p className="publish-count-overlays">
        Failed: {counts.failed ?? 0} · Blocked: {counts.blocked ?? 0} · Total:{' '}
        {counts.total ?? 0}
      </p>
    </section>
  )
}

export default function Publish() {
  const { activeTimetable, activeId, loading: timetableLoading } = useActiveTimetable()
  const { notify } = useToast()

  const [tab, setTab] = useState('summary')
  const [settings, setSettings] = useState(null)
  const [statusData, setStatusData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState('')

  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [semesterFilter, setSemesterFilter] = useState('all')
  const [sortBy, setSortBy] = useState('label')
  const [sortDir, setSortDir] = useState('asc')
  const [selected, setSelected] = useState(() => new Set())
  const [expandedIssues, setExpandedIssues] = useState(() => new Set())

  const [confirmRequest, setConfirmRequest] = useState(null)
  const [job, setJob] = useState(null)
  const [pendingOffer, setPendingOffer] = useState(null)
  const [affectedOffer, setAffectedOffer] = useState(null)
  const [payloadPreview, setPayloadPreview] = useState(null)
  const [diffPreview, setDiffPreview] = useState(null)

  const [verifyOpen, setVerifyOpen] = useState(false)
  const [verifyReport, setVerifyReport] = useState(null)
  const [verifyError, setVerifyError] = useState('')
  const [verifying, setVerifying] = useState(false)

  const [testingConnection, setTestingConnection] = useState(false)
  const [connectionCheck, setConnectionCheck] = useState(null)

  const cancelRef = useRef(false)
  const selectAllRef = useRef(null)

  const refreshAll = useCallback(
    async ({ quiet = false } = {}) => {
      if (!quiet) setLoading(true)
      setRefreshing(true)
      let failure = ''
      try {
        const settingsResponse = await window.api.publish.getSettings()
        if (settingsResponse.ok) setSettings(settingsResponse.data)
        else failure = settingsResponse.error || 'Could not load publish settings.'
        if (!activeId) {
          setStatusData(null)
          setLoadError(failure)
          return null
        }
        const statusResponse = await window.api.publish.statuses(activeId)
        if (statusResponse.ok) {
          setStatusData(statusResponse.data)
          setLoadError(failure)
          return statusResponse.data
        }
        failure = failure || statusResponse.error || 'Could not load publish status.'
        setLoadError(failure)
        return null
      } catch (error) {
        setLoadError(error.message || 'Could not load publish data.')
        return null
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [activeId]
  )

  useEffect(() => {
    setSelected(new Set())
    setExpandedIssues(new Set())
    setSearch('')
    setStatusFilter('all')
    setSemesterFilter('all')
    refreshAll()
  }, [refreshAll])

  useEffect(() => {
    const onChange = () => {
      setSelected(new Set())
      refreshAll()
    }
    window.addEventListener('publish-environment-changed', onChange)
    return () => window.removeEventListener('publish-environment-changed', onChange)
  }, [refreshAll])

  const activeEnvironment = settings?.activeEnvironment ?? statusData?.environment ?? 'test'
  const activeProfile = settings?.environments?.[activeEnvironment] ?? null
  const connectionConfigured = Boolean(activeProfile?.configured)
  const connectionReason = connectionConfigured
    ? ''
    : `Publish connection is not configured for ${environmentLabel(activeEnvironment)}. Open Settings to add it.`

  useEffect(() => {
    setConnectionCheck(null)
    setVerifyOpen(false)
    setVerifyReport(null)
    setVerifyError('')
  }, [activeEnvironment])

  const statuses = useMemo(() => statusData?.statuses ?? [], [statusData])
  const sectionRows = useMemo(
    () => statuses.filter((entry) => entry.kind === 'section'),
    [statuses]
  )
  const teacherRows = useMemo(
    () => statuses.filter((entry) => entry.kind === 'teacher'),
    [statuses]
  )
  const sectionCounts = useMemo(() => statusCountsForKind(statuses, 'section'), [statuses])
  const teacherCounts = useMemo(() => statusCountsForKind(statuses, 'teacher'), [statuses])
  const attention = useMemo(() => needsAttention(statuses), [statuses])
  const semesterOptions = useMemo(
    () => semesterOptionsFromRows(sectionRows),
    [sectionRows]
  )

  const lastPublishAt = useMemo(() => {
    let latest = null
    for (const entry of statuses) {
      if (!entry.published_at) continue
      const time = Date.parse(entry.published_at)
      if (Number.isNaN(time)) continue
      if (!latest || time > latest.time) latest = { time, value: entry.published_at }
    }
    return latest?.value ?? null
  }, [statuses])

  const currentRows = useMemo(
    () => (tab === 'sections' ? sectionRows : tab === 'teachers' ? teacherRows : []),
    [tab, sectionRows, teacherRows]
  )

  const visibleRows = useMemo(
    () =>
      filterPublishRows(currentRows, {
        search,
        status: statusFilter,
        semester: tab === 'sections' ? semesterFilter : 'all',
        sortBy,
        sortDir
      }),
    [currentRows, search, statusFilter, semesterFilter, sortBy, sortDir, tab]
  )
  const visibleKeys = useMemo(() => visibleRows.map((row) => rowKey(row)), [visibleRows])
  const selectedRows = useMemo(
    () => selectedRowsFrom(currentRows, selected),
    [currentRows, selected]
  )

  const allPublishTargets = useMemo(
    () =>
      statuses.flatMap((row) => {
        const info = canPublishRow(row)
        return info.canPublish ? [{ row, action: info.action }] : []
      }),
    [statuses]
  )
  const selectedPublishTargets = useMemo(
    () =>
      selectedRows.flatMap((row) => {
        const info = canPublishRow(row)
        return info.canPublish ? [{ row, action: info.action }] : []
      }),
    [selectedRows]
  )
  const selectedUnpublishTargets = useMemo(
    () =>
      selectedRows
        .filter((row) => canUnpublishRow(row))
        .map((row) => ({ row, action: 'unpublish' })),
    [selectedRows]
  )
  const selectedRetryTargets = useMemo(
    () =>
      selectedRows.flatMap((row) => {
        const info = retryActionForRow(row)
        return info.canRetry ? [{ row, action: info.action }] : []
      }),
    [selectedRows]
  )

  const allSelected = allVisibleSelected(selected, visibleKeys)
  const someSelected = visibleKeys.some((key) => selected.has(key))

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = Boolean(someSelected && !allSelected)
    }
  }, [someSelected, allSelected])

  function selectTab(value) {
    setTab(value)
    setSearch('')
    setStatusFilter('all')
    setSemesterFilter('all')
    setSelected(new Set())
    setExpandedIssues(new Set())
  }

  function openAttention(entry) {
    setTab(entry.kind === 'section' ? 'sections' : 'teachers')
    setSearch(entry.label ?? entry.schedule_key ?? '')
    setStatusFilter('all')
    setSemesterFilter('all')
    setSelected(new Set())
    setExpandedIssues(new Set())
  }

  function clearFilters() {
    setSearch('')
    setStatusFilter('all')
    setSemesterFilter('all')
  }

  function toggleSort(key) {
    if (sortBy === key) {
      setSortDir((previous) => (previous === 'asc' ? 'desc' : 'asc'))
      return
    }
    setSortBy(key)
    setSortDir(key === 'label' || key === 'status' ? 'asc' : 'desc')
  }

  function toggleIssues(key) {
    setExpandedIssues((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  async function testConnection() {
    if (!connectionConfigured) return
    setTestingConnection(true)
    setConnectionCheck(null)
    try {
      const response = await window.api.publish.testConnection(activeEnvironment)
      if (response.ok) {
        setConnectionCheck({
          ok: true,
          message: response.data?.message || `Connected to ${response.data?.database ?? activeProfile?.database ?? 'MongoDB'}.`
        })
      } else {
        setConnectionCheck({ ok: false, message: response.error || 'Connection failed.' })
      }
    } catch (error) {
      setConnectionCheck({ ok: false, message: error.message || 'Connection failed.' })
    } finally {
      setTestingConnection(false)
    }
  }

  function collectWarnings(items) {
    const warnings = []
    for (const { row, action } of items) {
      if (action !== 'publish' && action !== 'republish') continue
      for (const warning of row.warnings ?? []) {
        warnings.push({
          key: rowKey(row),
          label: row.label ?? row.schedule_key,
          message: warning.message ?? warning.code ?? 'Warning'
        })
      }
    }
    return warnings
  }

  function openConfirm({ title, message, items, label, confirmLabel }) {
    if (!items.length) return
    setConfirmRequest({
      id: `${Date.now()}-${Math.random()}`,
      title,
      message,
      items,
      label,
      confirmLabel,
      environment: activeEnvironment,
      warnings: collectWarnings(items)
    })
  }

  function guardConnection() {
    if (connectionConfigured) return true
    notify('error', 'Publish connection not configured', [connectionReason])
    return false
  }

  function requestSinglePublish(row) {
    if (!guardConnection()) return
    const info = canPublishRow(row)
    if (!info.canPublish) {
      notify('info', 'Cannot publish this schedule', [info.reason])
      return
    }
    openConfirm({
      title: info.action === 'republish' ? 'Republish this schedule?' : 'Publish this schedule?',
      message: `${row.label ?? row.schedule_key} will be sent to the ${environmentLabel(activeEnvironment)} environment.`,
      items: [{ row, action: info.action }],
      label: info.action === 'republish' ? 'Republish schedule' : 'Publish schedule',
      confirmLabel: info.action === 'republish' ? 'Republish' : 'Publish'
    })
  }

  function requestSingleUnpublish(row) {
    if (!guardConnection()) return
    if (!canUnpublishRow(row)) return
    openConfirm({
      title: 'Unpublish this schedule?',
      message: `${row.label ?? row.schedule_key} will be withdrawn from the ${environmentLabel(activeEnvironment)} environment.`,
      items: [{ row, action: 'unpublish' }],
      label: 'Unpublish schedule',
      confirmLabel: 'Unpublish'
    })
  }

  function requestBulkPublish() {
    if (!guardConnection()) return
    if (!selectedPublishTargets.length) return
    openConfirm({
      title: 'Publish selected schedules?',
      message: `${selectedPublishTargets.length} selected schedule${selectedPublishTargets.length === 1 ? '' : 's'} will be sent to the ${environmentLabel(activeEnvironment)} environment.`,
      items: selectedPublishTargets,
      label: 'Publish selected schedules',
      confirmLabel: 'Publish selected'
    })
  }

  function requestBulkUnpublish() {
    if (!guardConnection()) return
    if (!selectedUnpublishTargets.length) return
    openConfirm({
      title: 'Unpublish selected schedules?',
      message: `${selectedUnpublishTargets.length} selected schedule${selectedUnpublishTargets.length === 1 ? '' : 's'} will be withdrawn from the ${environmentLabel(activeEnvironment)} environment.`,
      items: selectedUnpublishTargets,
      label: 'Unpublish selected schedules',
      confirmLabel: 'Unpublish selected'
    })
  }

  function requestBulkRetry() {
    if (!guardConnection()) return
    if (!selectedRetryTargets.length) return
    openConfirm({
      title: 'Retry failed schedules?',
      message: `${selectedRetryTargets.length} failed schedule${selectedRetryTargets.length === 1 ? '' : 's'} will be retried in the ${environmentLabel(activeEnvironment)} environment.`,
      items: selectedRetryTargets,
      label: 'Retry failed schedules',
      confirmLabel: 'Retry failed'
    })
  }

  function requestPublishAll() {
    if (!guardConnection()) return
    if (!allPublishTargets.length) return
    const blocked = statuses.filter((entry) => entry.blocked).length
    openConfirm({
      title: 'Publish all changes?',
      message:
        `This will send ${allPublishTargets.length} schedule${allPublishTargets.length === 1 ? '' : 's'} to the ${environmentLabel(activeEnvironment)} environment. ` +
        (blocked > 0
          ? 'Blocked schedules are skipped.'
          : 'Unchanged published schedules are skipped.')
      ,
      items: allPublishTargets,
      label: 'Publish all changes',
      confirmLabel: 'Publish all changes'
    })
  }

  async function executeItem(item, environment, confirmWarnings) {
    const { row, action } = item
    const options = { environment }
    if (action === 'publish' || action === 'republish') {
      options.confirmWarnings = confirmWarnings
    }
    let response
    try {
      if (action === 'publish') {
        response =
          row.kind === 'section'
            ? await window.api.publish.section(activeId, row.section_id, options)
            : await window.api.publish.teacher(activeId, row.teacher_id, options)
      } else if (action === 'republish') {
        response = await window.api.publish.republish(
          activeId,
          row.kind,
          row.schedule_key,
          options
        )
      } else {
        response = await window.api.publish.unpublish(
          activeId,
          row.kind,
          row.schedule_key,
          options
        )
      }
    } catch (error) {
      return {
        kind: row.kind,
        schedule_key: row.schedule_key,
        action,
        result: 'failed',
        error: error.message || 'Action failed.'
      }
    }
    if (response?.ok && response.data) return { ...response.data, action }
    return {
      kind: row.kind,
      schedule_key: row.schedule_key,
      action,
      result: 'failed',
      revision: row.revision ?? null,
      content_hash: row.content_hash ?? null,
      error: response?.error || 'Action failed.'
    }
  }

  async function runOperation(items, { label, environment, confirmWarnings = false }) {
    if (!items.length) return
    cancelRef.current = false
    setPendingOffer(null)
    const total = items.length
    const progressItems = items.map(({ row, action }) => ({
      key: `${rowKey(row)}:${action}`,
      kind: row.kind,
      schedule_key: row.schedule_key,
      label: row.label ?? row.schedule_key,
      action
    }))
    const results = new Array(total).fill(null)
    let completed = 0
    let nextIndex = 0

    setJob({
      status: 'running',
      label,
      environment,
      total,
      completed: 0,
      items: progressItems,
      results: [...results],
      cancelled: false,
      cancelling: false
    })

    const worker = async () => {
      while (true) {
        if (cancelRef.current) return
        const index = nextIndex
        nextIndex += 1
        if (index >= total) return
        const item = items[index]
        let result
        try {
          result = decorateResult(
            await executeItem(item, environment, confirmWarnings),
            item
          )
        } catch (error) {
          result = decorateResult(
            { result: 'failed', error: error.message || 'Action failed.' },
            item
          )
        }
        results[index] = result
        completed += 1
        setJob((previous) =>
          previous
            ? { ...previous, completed, results: [...results] }
            : previous
        )
      }
    }

    const laneCount = Math.min(5, total)
    await Promise.all(Array.from({ length: laneCount }, () => worker()))

    const wasCancelled = cancelRef.current
    for (let index = 0; index < total; index += 1) {
      if (results[index]) continue
      const item = items[index]
      results[index] = decorateResult(
        { result: 'cancelled', action: item.action, error: null },
        item
      )
    }
    const cancelled = wasCancelled && results.some((entry) => entry.result === 'cancelled')
    const finishedCount = results.filter((entry) => entry.result !== 'cancelled').length

    const fresh = await refreshAll({ quiet: true })
    const publishedSections = items.filter((item, index) => {
      const result = results[index]
      return (
        item.row.kind === 'section' &&
        item.row.section_id &&
        (result?.result === 'published' || result?.result === 'republished')
      )
    })
    if (publishedSections.length > 0) {
      const sectionIds = [
        ...new Set(publishedSections.map((item) => Number(item.row.section_id)))
      ]
      const affected = affectedTeachersForSections(fresh?.statuses ?? [], sectionIds)
      if (affected.length > 0) {
        setPendingOffer({
          id: `${Date.now()}-${Math.random()}`,
          teachers: affected,
          environment,
          sectionIds
        })
      }
    }

    setJob({
      status: 'done',
      label,
      environment,
      total,
      completed: finishedCount,
      items: progressItems,
      results,
      cancelled,
      cancelling: false
    })

    const summary = {}
    for (const result of results) {
      summary[result.result] = (summary[result.result] ?? 0) + 1
    }
    const failed =
      (summary.failed ?? 0) +
      (summary.blocked ?? 0) +
      (summary.needs_confirmation ?? 0)
    if (failed > 0) {
      notify(
        'warning',
        `${label} finished with ${failed} item${failed === 1 ? '' : 's'} needing attention`,
        []
      )
    } else if (summary.cancelled > 0) {
      notify('info', `${label} cancelled`, [
        `${summary.cancelled} item${summary.cancelled === 1 ? '' : 's'} did not start.`
      ])
    } else {
      notify('success', `${label} complete`, [])
    }
  }

  function cancelJob() {
    cancelRef.current = true
    setJob((previous) => (previous ? { ...previous, cancelling: true } : previous))
  }

  function closeJobDialog() {
    setJob(null)
    if (pendingOffer) {
      setAffectedOffer(pendingOffer)
      setPendingOffer(null)
    }
  }

  function handleConfirmDialog(flags) {
    const request = confirmRequest
    setConfirmRequest(null)
    if (!request) return
    runOperation(request.items, {
      label: request.label,
      environment: request.environment,
      confirmWarnings: flags.confirmWarnings
    })
  }

  function handleAffectedConfirm(selectedTeachers, flags) {
    const offer = affectedOffer
    setAffectedOffer(null)
    if (!offer || selectedTeachers.length === 0) return
    const items = selectedTeachers.map((row) => ({
      row,
      action: row.status === 'unpublished' ? 'republish' : 'publish'
    }))
    runOperation(items, {
      label: 'Publish affected teachers',
      environment: offer.environment,
      confirmWarnings: flags.confirmWarnings
    })
  }

  async function runVerify() {
    if (!guardConnection()) return
    setVerifying(true)
    setVerifyError('')
    setVerifyReport(null)
    setVerifyOpen(true)
    try {
      const response = await window.api.publish.verify(activeId, activeEnvironment)
      if (response.ok) {
        setVerifyReport(response.data)
      } else {
        setVerifyError(response.error || 'Verification failed.')
      }
    } catch (error) {
      setVerifyError(error.message || 'Verification failed.')
    } finally {
      setVerifying(false)
    }
  }

  async function applyVerifyFix(entry, fix) {
    let response
    try {
      response = await window.api.publish.verifyFix(activeId, {
        environment: activeEnvironment,
        kind: entry.kind,
        scheduleKey: entry.schedule_key,
        action: fix.action
      })
    } catch (error) {
      return { ok: false, error: error.message || 'The fix failed. Try again.' }
    }
    await refreshAll({ quiet: true })
    const again = await window.api.publish.verify(activeId, activeEnvironment)
    if (again.ok) {
      setVerifyReport(again.data)
      setVerifyError('')
    } else if (!response.ok) {
      setVerifyError(response.error || 'The fix failed. Try again.')
    }
    return response
  }

  async function openDiff(row) {
    setDiffPreview({
      title: row.label ?? row.schedule_key,
      loading: true,
      error: '',
      data: null
    })
    try {
      const response = await window.api.publish.diff(
        activeId,
        row.kind,
        row.schedule_key,
        activeEnvironment
      )
      setDiffPreview((previous) => {
        if (!previous) return previous
        if (response.ok) return { ...previous, loading: false, data: response.data }
        return { ...previous, loading: false, error: response.error || 'Could not load changes.' }
      })
    } catch (error) {
      setDiffPreview((previous) =>
        previous
          ? { ...previous, loading: false, error: error.message || 'Could not load changes.' }
          : previous
      )
    }
  }

  async function openPayload(row) {
    setPayloadPreview({
      title: row.label ?? row.schedule_key,
      loading: true,
      error: '',
      data: null
    })
    try {
      const response = await window.api.publish.payload(activeId, row.kind, row.schedule_key)
      setPayloadPreview((previous) => {
        if (!previous) return previous
        if (response.ok) return { ...previous, loading: false, data: response.data }
        return { ...previous, loading: false, error: response.error || 'Could not load payload.' }
      })
    } catch (error) {
      setPayloadPreview((previous) =>
        previous
          ? { ...previous, loading: false, error: error.message || 'Could not load payload.' }
          : previous
      )
    }
  }

  if (timetableLoading) {
    return (
      <div className="publish-page">
        <h1>Publish</h1>
        <p className="muted">Loading your timetable…</p>
      </div>
    )
  }

  if (!activeTimetable) {
    return (
      <div className="publish-page">
        <h1>Publish</h1>
        <div className="empty-state">
          <p>No timetable yet. Create one in Timetable Setup to publish its sections and teachers.</p>
          <Link className="button" to="/timetable-setup">
            Open Timetable Setup
          </Link>
        </div>
      </div>
    )
  }

  const environmentBadge = (
    <span className={`publish-env-badge publish-env-badge-${activeEnvironment}`}>
      Environment: {environmentLabel(activeEnvironment)}
    </span>
  )

  return (
    <div className="publish-page">
      <div className="page-heading">
        <div>
          <h1>Publish</h1>
          <p className="muted">
            {activeTimetable.title} · Publish status is tracked per environment.
          </p>
        </div>
        <div className="publish-heading-actions">
          {environmentBadge}
          <Link className="button button-secondary button-small" to="/publish-history">
            Publish history
          </Link>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => refreshAll({ quiet: true })}
            disabled={refreshing || loading}
          >
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      <div className="tabs" role="tablist" aria-label="Publish views">
        {TABS.map((entry) => (
          <button
            key={entry.value}
            type="button"
            role="tab"
            id={`publish-tab-${entry.value}`}
            aria-selected={tab === entry.value}
            aria-controls={`publish-panel-${entry.value}`}
            className={tab === entry.value ? 'tab tab-active' : 'tab'}
            onClick={() => selectTab(entry.value)}
          >
            {entry.label}
          </button>
        ))}
      </div>

      {loadError && (
        <p className="form-error" role="alert">
          {loadError}
        </p>
      )}

      {loading && !statusData ? (
        <p className="muted">Loading publish status…</p>
      ) : (
        <>
          {tab === 'summary' && (
            <div
              id="publish-panel-summary"
              role="tabpanel"
              aria-labelledby="publish-tab-summary"
            >
              <section className="publish-panel" aria-labelledby="publish-connection-heading">
                <div className="panel-header">
                  <div>
                    <h2 id="publish-connection-heading">Environment and connection</h2>
                    <p className="muted small">
                      Publish status and publication rows belong to the active environment only.
                    </p>
                  </div>
                  <Link className="button button-secondary button-small" to="/settings">
                    Open Settings
                  </Link>
                </div>
                <div className="publish-connection-grid">
                  <div>
                    <span className="settings-label">Active environment</span>
                    {environmentBadge}
                  </div>
                  <div>
                    <span className="settings-label">Connection state</span>
                    <span
                      className={
                        connectionConfigured
                          ? 'publish-state publish-state-ok'
                          : 'publish-state publish-state-missing'
                      }
                    >
                      {connectionConfigured ? 'Configured' : 'Not configured'}
                    </span>
                  </div>
                  <div>
                    <span className="settings-label">Connection</span>
                    <code>{activeProfile?.connectionStringMasked ?? '—'}</code>
                  </div>
                  <div>
                    <span className="settings-label">Database</span>
                    <code>{activeProfile?.database ?? '—'}</code>
                  </div>
                </div>
                <div className="settings-actions">
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={testConnection}
                    disabled={!connectionConfigured || testingConnection}
                  >
                    {testingConnection ? 'Testing…' : 'Test connection'}
                  </button>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={runVerify}
                    disabled={!connectionConfigured || verifying}
                    title={
                      !connectionConfigured
                        ? connectionReason
                        : 'Compare server documents with local publish records'
                    }
                  >
                    {verifying ? 'Verifying…' : 'Verify with server'}
                  </button>
                  {connectionCheck && (
                    <span
                      role="status"
                      className={
                        connectionCheck.ok
                          ? 'publish-connection-check publish-connection-check-ok'
                          : 'publish-connection-check publish-connection-check-error'
                      }
                    >
                      {connectionCheck.message}
                    </span>
                  )}
                </div>
                {!connectionConfigured && (
                  <p className="publish-warning-text">
                    {connectionReason} Publish actions are disabled until a connection is saved.
                  </p>
                )}
              </section>

              <div className="publish-summary-grid">
                <StatusCountsCard
                  title="Sections"
                  description={`${sectionCounts.total} section${sectionCounts.total === 1 ? '' : 's'} in this timetable.`}
                  counts={sectionCounts}
                />
                <StatusCountsCard
                  title="Teachers"
                  description={`${teacherCounts.total} teacher${teacherCounts.total === 1 ? '' : 's'} in the master list.`}
                  counts={teacherCounts}
                />
              </div>

              <section className="publish-panel" aria-label="Publish all changes">
                <div className="panel-header">
                  <div>
                    <h2>Publish all changes</h2>
                    <p className="muted small">
                      Last publish: <strong>{formatTimestamp(lastPublishAt)}</strong>
                    </p>
                  </div>
                  <button
                    type="button"
                    className="button"
                    onClick={requestPublishAll}
                    disabled={
                      !connectionConfigured || allPublishTargets.length === 0 || loading
                    }
                    title={
                      !connectionConfigured
                        ? connectionReason
                        : allPublishTargets.length === 0
                          ? 'No schedules need publishing.'
                          : 'Publish all changes'
                    }
                  >
                    Publish all changes
                    {allPublishTargets.length > 0 ? ` (${allPublishTargets.length})` : ''}
                  </button>
                </div>
                {connectionConfigured && allPublishTargets.length === 0 && (
                  <p className="settings-note">
                    All schedules are published with their current content, or need fixes before
                    publishing.
                  </p>
                )}
              </section>

              <section className="publish-panel" aria-labelledby="publish-attention-heading">
                <div className="panel-header">
                  <div>
                    <h2 id="publish-attention-heading">Needs attention</h2>
                    <p className="muted small">
                      {attention.length > 0
                        ? `${attention.length} schedule${attention.length === 1 ? '' : 's'} need attention.`
                        : 'Nothing needs attention.'}
                    </p>
                  </div>
                </div>
                {attention.length === 0 ? (
                  <div className="empty-state empty-state-inline">
                    <p>No pending changes, failures, removed schedules, or blocked schedules.</p>
                  </div>
                ) : (
                  <ul className="publish-attention-list">
                    {attention.map((entry) => {
                      const key = rowKey(entry)
                      const reason = attentionReason(entry)
                      return (
                        <li key={key} className="publish-attention-item">
                          <div className="publish-attention-main">
                            <strong>{entry.label ?? entry.schedule_key}</strong>
                            <span className="publish-chip-row">
                              {rowChips(entry).map((chip) => (
                                <span
                                  key={chip.key}
                                  className={`publish-chip publish-chip-${chip.tone}`}
                                  title={
                                    chip.key === 'failed' && entry.last_error
                                      ? entry.last_error
                                      : undefined
                                  }
                                >
                                  {chip.label}
                                </span>
                              ))}
                            </span>
                            {reason && <span className="publish-attention-reason">{reason}</span>}
                          </div>
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            onClick={() => openAttention(entry)}
                          >
                            Open in {entry.kind === 'section' ? 'Sections' : 'Teachers'}
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>
            </div>
          )}

          {(tab === 'sections' || tab === 'teachers') && (
            <div
              id={`publish-panel-${tab}`}
              role="tabpanel"
              aria-labelledby={`publish-tab-${tab}`}
            >
              <div className="toolbar publish-toolbar">
                <input
                  type="search"
                  className="search-input"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={`Search ${tab} by name or schedule key`}
                  aria-label={`Search ${tab}`}
                />
                <label className="publish-filter">
                  <span>Status</span>
                  <select
                    className="publish-select"
                    value={statusFilter}
                    onChange={(event) => setStatusFilter(event.target.value)}
                  >
                    {PUBLISH_STATUS_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                {tab === 'sections' && (
                  <label className="publish-filter">
                    <span>Semester</span>
                    <select
                      className="publish-select"
                      value={semesterFilter}
                      onChange={(event) => setSemesterFilter(event.target.value)}
                    >
                      <option value="all">All semesters</option>
                      {semesterOptions.map((semester) => (
                        <option key={semester} value={String(semester)}>
                          Sem {semester}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <button
                  type="button"
                  className="button button-secondary button-small"
                  onClick={clearFilters}
                  disabled={
                    !search.trim() && statusFilter === 'all' && semesterFilter === 'all'
                  }
                >
                  Clear filters
                </button>
              </div>

              {selectedRows.length > 0 && (
                <div className="publish-bulk-bar" role="region" aria-label="Bulk actions">
                  <span>
                    <strong>{selectedRows.length}</strong> selected
                  </span>
                  <div className="publish-bulk-actions">
                    <button
                      type="button"
                      className="button button-small"
                      onClick={requestBulkPublish}
                      disabled={!connectionConfigured || selectedPublishTargets.length === 0}
                      title={
                        !connectionConfigured
                          ? connectionReason
                          : selectedPublishTargets.length === 0
                            ? 'No selected schedules can be published.'
                            : 'Publish selected'
                      }
                    >
                      Publish
                    </button>
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={requestBulkUnpublish}
                      disabled={!connectionConfigured || selectedUnpublishTargets.length === 0}
                      title={
                        !connectionConfigured
                          ? connectionReason
                          : selectedUnpublishTargets.length === 0
                            ? 'No selected schedules can be unpublished.'
                            : 'Unpublish selected'
                      }
                    >
                      Unpublish
                    </button>
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={requestBulkRetry}
                      disabled={!connectionConfigured || selectedRetryTargets.length === 0}
                      title={
                        !connectionConfigured
                          ? connectionReason
                          : selectedRetryTargets.length === 0
                            ? 'No selected schedules have a failed attempt.'
                            : 'Retry failed selected schedules'
                      }
                    >
                      Retry failed
                    </button>
                    <button
                      type="button"
                      className="button-link"
                      onClick={() => setSelected(new Set())}
                    >
                      Clear selection
                    </button>
                  </div>
                  <span className="muted small">
                    Environment: {environmentLabel(activeEnvironment)}
                  </span>
                </div>
              )}

              <div className="publish-table-wrap">
                <table className="publish-table">
                  <caption className="publish-table-caption">
                    {tab === 'sections' ? 'Section schedules' : 'Teacher schedules'} in the{' '}
                    {environmentLabel(activeEnvironment)} environment
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col" className="publish-check-col">
                        <input
                          ref={selectAllRef}
                          type="checkbox"
                          checked={allSelected}
                          onChange={(event) =>
                            setSelected(
                              toggleSelectAll(selected, visibleKeys, event.target.checked)
                            )
                          }
                          disabled={visibleRows.length === 0}
                          aria-label="Select all visible schedules"
                        />
                      </th>
                      {SORT_COLUMNS.map((column) => (
                        <th
                          key={column.key}
                          scope="col"
                          aria-sort={
                            sortBy === column.key
                              ? sortDir === 'asc'
                                ? 'ascending'
                                : 'descending'
                              : 'none'
                          }
                        >
                          <button
                            type="button"
                            className="publish-sort-button"
                            onClick={() => toggleSort(column.key)}
                          >
                            {column.label}
                            {sortBy === column.key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
                          </button>
                        </th>
                      ))}
                      <th scope="col" className="publish-actions-col">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="table-empty">
                          {currentRows.length === 0
                            ? `No ${tab} in this timetable.`
                            : 'No schedules match these filters.'}
                        </td>
                      </tr>
                    ) : (
                      visibleRows.map((row) => {
                        const key = rowKey(row)
                        const chips = rowChips(row)
                        const publishInfo = canPublishRow(row)
                        const issueCount = issueCountOf(row)
                        const canExpand = issueCount > 0 || Boolean(row.last_error)
                        const expanded = expandedIssues.has(key)
                        return (
                          <Fragment key={key}>
                            <tr className={row.failed || row.blocked ? 'publish-row-attention' : ''}>
                              <td className="publish-check-col">
                                <input
                                  type="checkbox"
                                  checked={selected.has(key)}
                                  onChange={(event) =>
                                    setSelected(
                                      toggleSelection(selected, key, event.target.checked)
                                    )
                                  }
                                  aria-label={`Select ${row.label ?? row.schedule_key}`}
                                />
                              </td>
                              <td>
                                <div className="publish-name-main">
                                  <strong>{row.label ?? row.schedule_key}</strong>
                                  {row.kind === 'teacher' && row.has_classes === false && (
                                    <span className="publish-note">No classes</span>
                                  )}
                                </div>
                                <span className="publish-key muted small">
                                  {row.schedule_key ?? '—'}
                                </span>
                              </td>
                              <td>
                                <div className="publish-chip-row">
                                  {chips.map((chip) => (
                                    <span
                                      key={chip.key}
                                      className={`publish-chip publish-chip-${chip.tone}`}
                                      title={
                                        chip.key === 'failed' && row.last_error
                                          ? row.last_error
                                          : undefined
                                      }
                                    >
                                      {chip.label}
                                    </span>
                                  ))}
                                </div>
                              </td>
                              <td>{row.revision ?? 0}</td>
                              <td>{formatTimestamp(row.published_at)}</td>
                              <td>
                                {canExpand ? (
                                  <button
                                    type="button"
                                    className="publish-issue-button"
                                    onClick={() => toggleIssues(key)}
                                    aria-expanded={expanded}
                                    aria-label={`${expanded ? 'Hide' : 'Show'} issues for ${row.label ?? row.schedule_key}`}
                                  >
                                    {issueCount > 0
                                      ? `${issueCount} issue${issueCount === 1 ? '' : 's'}`
                                      : 'Error'}
                                  </button>
                                ) : (
                                  '—'
                                )}
                              </td>
                              <td className="publish-row-actions">
                                {row.status !== 'published' && (
                                  <button
                                    type="button"
                                    className="table-action"
                                    onClick={() => requestSinglePublish(row)}
                                    disabled={!connectionConfigured || !publishInfo.canPublish}
                                    title={
                                      !connectionConfigured
                                        ? connectionReason
                                        : publishInfo.reason || publishInfo.label
                                    }
                                    aria-label={`${publishButtonLabel(row)} ${row.label ?? row.schedule_key}${
                                      !publishInfo.canPublish
                                        ? `: ${publishInfo.reason}`
                                        : ''
                                    }`}
                                  >
                                    {publishButtonLabel(row)}
                                  </button>
                                )}
                                {canUnpublishRow(row) && (
                                  <button
                                    type="button"
                                    className="table-action table-action-danger"
                                    onClick={() => requestSingleUnpublish(row)}
                                    disabled={!connectionConfigured}
                                    title={
                                      !connectionConfigured
                                        ? connectionReason
                                        : `Unpublish from ${environmentLabel(activeEnvironment)}`
                                    }
                                  >
                                    Unpublish
                                  </button>
                                )}
                                {row.schedule_key && Number(row.revision ?? 0) > 0 && (
                                  <button
                                    type="button"
                                    className="table-action"
                                    onClick={() => openDiff(row)}
                                    title="Compare the draft with the published version"
                                  >
                                    What changed
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="table-action"
                                  onClick={() => openPayload(row)}
                                >
                                  View payload
                                </button>
                                {row.blocked && publishInfo.reason && (
                                  <span className="publish-block-reason">{publishInfo.reason}</span>
                                )}
                              </td>
                            </tr>
                            {expanded && (
                              <tr className="publish-issue-row">
                                <td colSpan={7}>
                                  {row.errors?.length > 0 && (
                                    <div className="publish-issue-group">
                                      <h3>Errors ({row.errors.length})</h3>
                                      <ul>
                                        {row.errors.map((issue, index) => (
                                          <li key={`error-${index}`} className="publish-issue">
                                            <span className="publish-chip publish-chip-danger">
                                              Error
                                            </span>
                                            <span>{issue.message ?? issue.code ?? 'Error'}</span>
                                          </li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}
                                  {row.warnings?.length > 0 && (
                                    <div className="publish-issue-group">
                                      <h3>Warnings ({row.warnings.length})</h3>
                                      <ul>
                                        {row.warnings.map((issue, index) => (
                                          <li key={`warning-${index}`} className="publish-issue">
                                            <span className="publish-chip publish-chip-warning">
                                              Warning
                                            </span>
                                            <span>{issue.message ?? issue.code ?? 'Warning'}</span>
                                          </li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}
                                  {row.last_error && (
                                    <p className="publish-last-error">
                                      <strong>Last publish error:</strong> {row.last_error}
                                    </p>
                                  )}
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {confirmRequest && (
        <PublishConfirmDialog
          key={confirmRequest.id}
          request={confirmRequest}
          onCancel={() => setConfirmRequest(null)}
          onConfirm={handleConfirmDialog}
        />
      )}

      {job && (
        <OperationProgressDialog
          job={job}
          onCancel={cancelJob}
          onClose={closeJobDialog}
        />
      )}

      {affectedOffer && (
        <AffectedTeachersDialog
          key={affectedOffer.id}
          offer={affectedOffer}
          onCancel={() => setAffectedOffer(null)}
          onConfirm={handleAffectedConfirm}
        />
      )}

      {payloadPreview && (
        <PayloadDialog preview={payloadPreview} onClose={() => setPayloadPreview(null)} />
      )}

      {diffPreview && (
        <ScheduleDiffDialog preview={diffPreview} onClose={() => setDiffPreview(null)} />
      )}

      {verifyOpen && (
        <VerifyDialog
          report={verifyReport}
          error={verifyError}
          environment={activeEnvironment}
          onFix={applyVerifyFix}
          onClose={() => setVerifyOpen(false)}
        />
      )}
    </div>
  )
}
