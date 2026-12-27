import { afterEach, describe, expect, it } from 'vitest'
import { listPublishLog, queryPublishLog } from '../src/main/publishService.js'
import {
  buildHistoryQuery,
  formatHistoryTime,
  historyActionLabel,
  historyDetail,
  historyResultMeta
} from '../src/renderer/src/lib/publishHistoryUi.js'
import { createPublishDb } from './helpers/publish-db.js'

function seedLog(db) {
  const insert = db.prepare(
    'INSERT INTO publish_log (at, action, schedule_key, result, detail) VALUES (?, ?, ?, ?, ?)'
  )
  insert.run(
    '2026-12-24 10:00:00',
    'publish',
    'K1',
    'published',
    JSON.stringify({ environment: 'test', kind: 'section', timetable_id: 1, revision: 1 })
  )
  insert.run(
    '2026-12-25 11:00:00',
    'publish',
    'K2',
    'failed',
    JSON.stringify({ environment: 'production', kind: 'teacher', error: 'offline' })
  )
  insert.run(
    '2026-12-25 12:00:00',
    'publish_bulk',
    null,
    'cancelled',
    JSON.stringify({ environment: 'test', total: 5 })
  )
  insert.run(
    '2026-12-25 13:00:00',
    'verify_fix',
    'K1',
    'adopted',
    JSON.stringify({ environment: 'test', kind: 'section', fix: 'adopt_server' })
  )
  insert.run('2026-12-25 14:00:00', 'publish', 'K9', 'blocked', 'not json')
}

describe('queryPublishLog', () => {
  const cleanups = []
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup()
  })

  it('lists newest first with parsed detail and tolerates bad detail JSON', () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    seedLog(db)
    const result = queryPublishLog(db, {})
    expect(result.total).toBe(5)
    expect(result.entries.map((entry) => entry.id)).toEqual([5, 4, 3, 2, 1])
    expect(result.entries[0]).toMatchObject({
      action: 'publish',
      schedule_key: 'K9',
      result: 'blocked',
      detail: {},
      environment: null
    })
    expect(result.entries[3]).toMatchObject({
      action: 'publish',
      environment: 'production',
      kind: 'teacher',
      error: 'offline'
    })
    expect(result.entries[3].schedule_key).toBe('K2')
  })

  it('filters by action, bulk group, result, environment, kind, search and date', () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    seedLog(db)

    expect(queryPublishLog(db, { action: 'publish' }).entries.map((entry) => entry.id)).toEqual([
      5, 2, 1
    ])
    expect(queryPublishLog(db, { action: 'bulk' }).entries.map((entry) => entry.id)).toEqual([3])
    expect(queryPublishLog(db, { result: 'failed' }).entries.map((entry) => entry.id)).toEqual([2])
    expect(queryPublishLog(db, { environment: 'production' }).total).toBe(1)
    expect(queryPublishLog(db, { kind: 'teacher' }).entries.map((entry) => entry.id)).toEqual([2])
    expect(queryPublishLog(db, { search: 'offline' }).entries.map((entry) => entry.id)).toEqual([2])
    expect(queryPublishLog(db, { from: '2026-12-25', to: '2026-12-25' }).total).toBe(4)
    expect(queryPublishLog(db, { to: '2026-12-24' }).total).toBe(1)
    expect(queryPublishLog(db, { search: 'K1', action: 'verify_fix' }).total).toBe(1)
  })

  it('paginates with limit and offset and keeps listPublishLog compatible', () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    seedLog(db)
    const page = queryPublishLog(db, { limit: 2, offset: 1 })
    expect(page.total).toBe(5)
    expect(page.entries.map((entry) => entry.id)).toEqual([4, 3])
    expect(page.limit).toBe(2)
    expect(page.offset).toBe(1)
    expect(listPublishLog(db, 2).map((row) => row.id)).toEqual([5, 4])
  })
})

describe('publishHistoryUi helpers', () => {
  it('builds a trimmed IPC query and omits all/empty filters', () => {
    expect(
      buildHistoryQuery({
        search: '  KN ',
        action: 'all',
        result: 'failed',
        environment: '',
        kind: 'teacher',
        from: '2026-12-01',
        to: '  ',
        limit: 50
      })
    ).toEqual({
      action: undefined,
      search: 'KN',
      result: 'failed',
      kind: 'teacher',
      from: '2026-12-01',
      limit: 50
    })
    // action 'all' must not appear in the built query
    const query = buildHistoryQuery({ action: 'all', environment: 'all' })
    expect(Object.keys(query)).toEqual([])
  })

  it('formats result chips, action labels, detail text and timestamps', () => {
    expect(historyResultMeta('failed')).toMatchObject({ label: 'Failed', tone: 'danger' })
    expect(historyResultMeta('adopted')).toMatchObject({ label: 'Adopted from server' })
    expect(historyActionLabel('publish_bulk')).toBe('Publish (bulk)')
    expect(historyActionLabel('verify_fix')).toBe('Verify fix')
    expect(historyActionLabel('other')).toBe('other')
    expect(
      historyDetail({
        environment: 'test',
        kind: 'section',
        revision: 2,
        error: 'offline',
        detail: { total: 5, error_count: 2, warning_count: 1 }
      })
    ).toBe('test · section · revision 2 · offline · 5 item(s) · 2 error(s) · 1 warning(s)')
    expect(historyDetail({ detail: { fix: 'adopt_server' } })).toBe('fix: adopt_server')
    expect(formatHistoryTime('2026-12-25 10:30:00')).not.toBe('2026-12-25 10:30:00')
    expect(formatHistoryTime(null)).toBe('—')
  })
})
