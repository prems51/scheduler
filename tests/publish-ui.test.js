import { describe, expect, it } from 'vitest'
import {
  affectedTeachersForSections,
  allVisibleSelected,
  canPublishRow,
  canUnpublishRow,
  filterPublishRows,
  formatTimestamp,
  matchesStatusFilter,
  needsAttention,
  PUBLISH_STATUS_OPTIONS,
  retryActionForRow,
  rowChips,
  rowKey,
  rowNeedsAttention,
  selectedRowsFrom,
  semesterOptionsFromRows,
  statusChip,
  statusCountsForKind,
  toggleSelectAll,
  toggleSelection
} from '../src/renderer/src/lib/publishUi.js'

function makeRows() {
  return [
    {
      kind: 'section',
      schedule_key: 'K-B',
      label: 'Sem 5-B',
      semester: 5,
      status: 'published',
      failed: false,
      blocked: false,
      revision: 2,
      published_at: '2026-12-25T10:30:00.000Z',
      issue_count: 0,
      errors: [],
      warnings: []
    },
    {
      kind: 'section',
      schedule_key: 'K-A',
      label: 'Sem 3-A',
      semester: 3,
      status: 'changes_pending',
      failed: true,
      blocked: false,
      revision: 1,
      published_at: '2026-12-24T10:30:00.000Z',
      issue_count: 1,
      errors: [],
      warnings: [{ level: 'warning', code: 'constraint-override', message: 'Override' }]
    },
    {
      kind: 'section',
      schedule_key: 'K-C',
      label: 'Sem 5-C',
      semester: 5,
      status: 'not_published',
      failed: false,
      blocked: true,
      revision: 0,
      published_at: null,
      issue_count: 1,
      errors: [{ level: 'error', code: 'missing-venue', message: 'Slot has no venue.' }],
      warnings: []
    },
    {
      kind: 'teacher',
      schedule_key: 'T-KN',
      label: 'KN - Ms. Kanchan',
      semester: null,
      status: 'unpublished',
      failed: false,
      blocked: false,
      revision: 3,
      published_at: '2026-12-23T10:30:00.000Z',
      issue_count: 0,
      errors: [],
      warnings: []
    },
    {
      kind: 'teacher',
      schedule_key: 'T-ROS',
      label: 'ROS - Mr. Roshan',
      semester: null,
      status: 'removed_from_draft',
      failed: false,
      blocked: false,
      revision: 1,
      published_at: '2026-12-22T10:30:00.000Z',
      issue_count: 0,
      errors: [],
      warnings: []
    }
  ]
}

describe('publishUi status chips', () => {
  it('returns clear labels and tones for each status', () => {
    expect(statusChip('published')).toMatchObject({ label: 'Published', tone: 'success' })
    expect(statusChip('changes_pending')).toMatchObject({
      label: 'Changes pending',
      tone: 'warning'
    })
    expect(statusChip('not_published')).toMatchObject({ label: 'Not published', tone: 'neutral' })
    expect(statusChip('unpublished')).toMatchObject({ label: 'Unpublished', tone: 'muted' })
    expect(statusChip('removed_from_draft')).toMatchObject({
      label: 'Removed from draft',
      tone: 'danger'
    })
    expect(PUBLISH_STATUS_OPTIONS.some((option) => option.value === 'all')).toBe(true)
  })

  it('adds Failed and Blocked overlay chips', () => {
    const chips = rowChips({ status: 'changes_pending', failed: true, blocked: true })
    expect(chips.map((chip) => chip.key)).toEqual(['changes_pending', 'failed', 'blocked'])
    expect(rowChips({ status: 'published', failed: false, blocked: false })).toHaveLength(1)
  })
})

describe('publishUi filters and sorting', () => {
  it('filters by search, status and semester', () => {
    const rows = makeRows()
    expect(filterPublishRows(rows, { search: 'sem 5' }).map((row) => row.schedule_key)).toEqual([
      'K-B',
      'K-C'
    ])
    expect(
      filterPublishRows(rows, { status: 'changes_pending' }).map((row) => row.schedule_key)
    ).toEqual(['K-A'])
    expect(filterPublishRows(rows, { status: 'failed' }).map((row) => row.schedule_key)).toEqual([
      'K-A'
    ])
    expect(filterPublishRows(rows, { status: 'blocked' }).map((row) => row.schedule_key)).toEqual([
      'K-C'
    ])
    expect(
      filterPublishRows(rows, { semester: 5 }).map((row) => row.schedule_key)
    ).toEqual(['K-B', 'K-C'])
    expect(matchesStatusFilter(rows[1], 'needs_attention')).toBe(true)
    expect(rowNeedsAttention(rows[0])).toBe(false)
  })

  it('sorts by name, revision, published time and issues in both directions', () => {
    const rows = makeRows()
    expect(
      filterPublishRows(rows, { sortBy: 'label', sortDir: 'desc' })
        .slice(0, 3)
        .map((row) => row.schedule_key)
    ).toEqual(['K-C', 'K-B', 'K-A'])
    expect(
      filterPublishRows(rows, { sortBy: 'revision', sortDir: 'desc' }).map(
        (row) => row.schedule_key
      )
    ).toEqual(['T-KN', 'K-B', 'K-A', 'T-ROS', 'K-C'])
    expect(
      filterPublishRows(rows, { sortBy: 'issues', sortDir: 'desc' })
        .slice(0, 2)
        .map((row) => row.schedule_key)
    ).toEqual(['K-A', 'K-C'])
    const byTime = filterPublishRows(rows, { sortBy: 'published_at', sortDir: 'asc' })
    expect(byTime[0].schedule_key).toBe('K-C')
    expect(byTime[byTime.length - 1].schedule_key).toBe('K-B')
  })

  it('builds sorted semester options for sections only', () => {
    expect(semesterOptionsFromRows(makeRows())).toEqual([3, 5])
    expect(semesterOptionsFromRows([{ semester: null }, { semester: '4' }, { semester: 2 }])).toEqual([
      2, 4
    ])
  })
})

describe('publishUi selection and summary helpers', () => {
  it('toggles individual rows and all visible rows', () => {
    const rows = makeRows()
    const keys = rows.map(rowKey)
    let selected = new Set()
    selected = toggleSelection(selected, keys[0], true)
    selected = toggleSelection(selected, keys[1], true)
    expect([...selected]).toEqual([keys[0], keys[1]])
    expect(allVisibleSelected(selected, keys)).toBe(false)
    selected = toggleSelectAll(selected, keys, true)
    expect(allVisibleSelected(selected, keys)).toBe(true)
    expect(selectedRowsFrom(rows, selected).map((row) => row.schedule_key)).toContain('T-KN')
    selected = toggleSelection(selected, keys[0], false)
    expect(selected.has(keys[0])).toBe(false)
    selected = toggleSelectAll(selected, keys, false)
    expect(selected.size).toBe(0)
    expect(allVisibleSelected(selected, [])).toBe(false)
  })

  it('counts statuses per kind and lists needs-attention rows', () => {
    const rows = makeRows()
    expect(statusCountsForKind(rows, 'section')).toMatchObject({
      total: 3,
      published: 1,
      changes_pending: 1,
      not_published: 1,
      failed: 1,
      blocked: 1
    })
    expect(statusCountsForKind(rows, 'teacher')).toMatchObject({
      total: 2,
      unpublished: 1,
      removed_from_draft: 1
    })
    expect(needsAttention(rows).map((row) => row.schedule_key)).toEqual([
      'K-A',
      'K-C',
      'T-ROS'
    ])
  })

  it('derives row publish and unpublish actions, including blocked reasons', () => {
    const rows = makeRows()
    expect(canPublishRow(rows[0])).toMatchObject({ canPublish: false })
    expect(canPublishRow(rows[1])).toMatchObject({
      canPublish: true,
      action: 'publish',
      label: 'Publish changes'
    })
    expect(canPublishRow(rows[2])).toMatchObject({
      canPublish: false,
      reason: 'Slot has no venue.'
    })
    expect(canPublishRow(rows[3])).toMatchObject({
      canPublish: true,
      action: 'republish',
      label: 'Republish'
    })
    expect(canPublishRow(rows[4]).canPublish).toBe(false)
    expect(canUnpublishRow(rows[0])).toBe(true)
    expect(canUnpublishRow(rows[1])).toBe(true)
    expect(canUnpublishRow(rows[2])).toBe(false)
    expect(canUnpublishRow(rows[3])).toBe(false)
    expect(canUnpublishRow(rows[4])).toBe(true)
  })

  it('derives retry actions for failed rows only', () => {
    const rows = makeRows()
    expect(retryActionForRow(rows[0]).canRetry).toBe(false)
    expect(retryActionForRow(rows[1])).toMatchObject({
      canRetry: true,
      action: 'publish',
      label: 'Retry publish changes'
    })
    expect(
      retryActionForRow({ status: 'unpublished', failed: true, blocked: false }).action
    ).toBe('republish')
    expect(
      retryActionForRow({ status: 'removed_from_draft', failed: true, blocked: false }).action
    ).toBe('unpublish')
    expect(
      retryActionForRow({
        status: 'changes_pending',
        failed: true,
        blocked: true,
        errors: [{ message: 'Bad slot' }]
      })
    ).toMatchObject({ canRetry: false, reason: 'Bad slot' })
  })

  it('offers affected changes_pending teachers for published sections', () => {
    const statuses = [
      {
        kind: 'teacher',
        schedule_key: 'T-KN',
        label: 'KN - Ms. Kanchan',
        status: 'changes_pending',
        blocked: false,
        section_ids: [10, 11]
      },
      {
        kind: 'teacher',
        schedule_key: 'T-PAG',
        label: 'PAG - Ms. Prachi Gupta',
        status: 'changes_pending',
        blocked: false,
        section_ids: [11]
      },
      {
        kind: 'teacher',
        schedule_key: 'T-ATS',
        label: 'ATS - Dr. Amit Sharma',
        status: 'changes_pending',
        blocked: false,
        section_ids: [10]
      },
      {
        kind: 'teacher',
        schedule_key: 'T-VB',
        label: 'VB - Dr. V. Bansal',
        status: 'published',
        blocked: false,
        section_ids: [10]
      },
      {
        kind: 'teacher',
        schedule_key: 'T-RUG',
        label: 'RUG - Mr. R. Gupta',
        status: 'changes_pending',
        blocked: true,
        section_ids: [11]
      }
    ]
    expect(affectedTeachersForSections(statuses, [11]).map((entry) => entry.schedule_key)).toEqual([
      'T-KN',
      'T-PAG'
    ])
    expect(affectedTeachersForSections(statuses, [])).toEqual([])
  })

  it('formats timestamps safely', () => {
    expect(formatTimestamp(null)).toBe('—')
    expect(formatTimestamp('not a date')).toBe('not a date')
    expect(typeof formatTimestamp('2026-12-25T10:30:00.000Z')).toBe('string')
  })
})
