import { buildSectionDoc, buildTeacherDoc } from '../../desktop-shared/publishPayload.js'
import { validatePublishReadiness } from '../../desktop-shared/publishValidation.js'
import { buildPublishSnapshot } from './identityApi.js'
import { contentHashOf, withPublishMetadata } from './publishHash.js'
import { teacherIdsUsedInSnapshot } from './publishPayloads.js'
import { buildKeyIndex, mapIssuesToScheduleKeys } from './publishIssues.js'
import { sanitizeStoreError } from './publishStore.js'
import {
  classifyPublishError,
  withPublishRetry
} from './publishErrors.js'
import { fail, requireId } from './validators.js'

export const ENVIRONMENTS = Object.freeze(['test', 'production'])
const DEFAULT_ENVIRONMENT = 'test'
const DEFAULT_CONCURRENCY = 5
const MAX_CAS_ATTEMPTS = 6

function resolveEnvironment(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_ENVIRONMENT
  const environment = String(value).trim().toLowerCase()
  if (!ENVIRONMENTS.includes(environment)) {
    fail('Environment must be "test" or "production".')
  }
  return environment
}

function resolveKind(value) {
  const kind = String(value ?? '').trim()
  if (kind !== 'section' && kind !== 'teacher') {
    fail('Publish kind must be "section" or "teacher".')
  }
  return kind
}

function resolveScheduleKey(value) {
  const key = String(value ?? '').trim()
  if (!key) fail('Schedule key is required.')
  return key
}

function resolveNow(value) {
  if (typeof value === 'function') {
    const resolved = value()
    return resolved instanceof Date ? resolved.toISOString() : String(resolved)
  }
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string' && value.trim()) return value.trim()
  return new Date().toISOString()
}

function resolveConcurrency(value) {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_CONCURRENCY
  return Math.min(parsed, 20)
}

function readPublication(db, environment, scheduleKey) {
  return (
    db
      .prepare('SELECT * FROM publications WHERE environment = ? AND schedule_key = ?')
      .get(environment, scheduleKey) ?? null
  )
}

function writePublishLog(db, { action, scheduleKey = null, result, detail = null }) {
  db.prepare(
    'INSERT INTO publish_log (action, schedule_key, result, detail) VALUES (?, ?, ?, ?)'
  ).run(
    action,
    scheduleKey,
    result,
    detail === null || detail === undefined ? null : JSON.stringify(detail)
  )
}

function prepareContext(db, timetableId) {
  const id = requireId(timetableId, 'Timetable')
  const snapshot = buildPublishSnapshot(db, id)
  const issues = validatePublishReadiness(snapshot)
  const errors = issues.filter((issue) => issue.level === 'error')
  const warnings = issues.filter((issue) => issue.level === 'warning')
  const keyIndex = buildKeyIndex(snapshot)
  const blockedByKey = mapIssuesToScheduleKeys(snapshot, errors, keyIndex)
  return { timetableId: id, snapshot, issues, errors, warnings, keyIndex, blockedByKey }
}

function makeTarget(ctx, kind, id) {
  const numericId = requireId(id, kind === 'section' ? 'Section' : 'Teacher')
  const rows = kind === 'section' ? ctx.snapshot.sections : ctx.snapshot.teachers
  if (!rows.some((row) => Number(row.id) === numericId)) {
    fail(kind === 'section' ? 'That section is not in this timetable.' : 'That teacher no longer exists.')
  }
  const content =
    kind === 'section'
      ? buildSectionDoc(ctx.snapshot, numericId)
      : buildTeacherDoc(ctx.snapshot, numericId)
  if (!content || typeof content.scheduleKey !== 'string' || !content.scheduleKey) {
    throw new Error('The schedule key could not be built from the current draft.')
  }
  return {
    kind,
    id: numericId,
    sectionId: kind === 'section' ? numericId : null,
    teacherId: kind === 'teacher' ? numericId : null,
    scheduleKey: content.scheduleKey,
    content,
    draftHash: contentHashOf(content),
    buildError: null
  }
}

function tryMakeTarget(ctx, kind, id) {
  try {
    return makeTarget(ctx, kind, id)
  } catch (error) {
    return {
      kind,
      id: Number(id) || null,
      sectionId: kind === 'section' ? Number(id) || null : null,
      teacherId: kind === 'teacher' ? Number(id) || null : null,
      scheduleKey: null,
      content: null,
      draftHash: null,
      buildError: sanitizeStoreError(error)
    }
  }
}

function findDraftTargetByKey(ctx, kind, scheduleKey) {
  if (kind === 'section') {
    for (const section of ctx.snapshot.sections) {
      try {
        const target = makeTarget(ctx, 'section', section.id)
        if (target.scheduleKey === scheduleKey) return target
      } catch {
        // skip unbuildable sections
      }
    }
    return null
  }
  const usedTeacherIds = teacherIdsUsedInSnapshot(ctx.snapshot)
  for (const teacher of ctx.snapshot.teachers) {
    if (!usedTeacherIds.has(String(teacher.id))) continue
    try {
      const target = makeTarget(ctx, 'teacher', teacher.id)
      if (target.scheduleKey === scheduleKey) return target
    } catch {
      // skip unbuildable teachers
    }
  }
  return null
}

function resultOf(target, action, result, extra = {}) {
  const output = {
    kind: target.kind,
    schedule_key: target.scheduleKey ?? null,
    action,
    result,
    revision: extra.revision ?? null,
    content_hash: extra.content_hash ?? null,
    error: extra.error ?? null
  }
  if (Array.isArray(extra.issues) && extra.issues.length) output.issues = extra.issues
  if (Array.isArray(extra.warnings) && extra.warnings.length) output.warnings = extra.warnings
  return output
}

function savePublishSuccess(
  db,
  {
    timetableId,
    kind,
    environment,
    scheduleKey,
    sectionId = null,
    teacherId = null,
    revision,
    contentHash,
    publishedAt,
    attemptedAt
  }
) {
  db.prepare(
    `INSERT INTO publications
       (timetable_id, kind, environment, schedule_key, section_id, teacher_id,
        status, content_hash, revision, published_at, last_attempt_at, last_error)
     VALUES (?, ?, ?, ?, ?, ?, 'published', ?, ?, ?, ?, NULL)
     ON CONFLICT(environment, schedule_key) DO UPDATE SET
       timetable_id = excluded.timetable_id,
       kind = excluded.kind,
       section_id = excluded.section_id,
       teacher_id = excluded.teacher_id,
       status = 'published',
       content_hash = excluded.content_hash,
       revision = excluded.revision,
       published_at = excluded.published_at,
       last_attempt_at = excluded.last_attempt_at,
       last_error = NULL`
  ).run(
    timetableId,
    kind,
    environment,
    scheduleKey,
    sectionId,
    teacherId,
    contentHash,
    revision,
    publishedAt,
    attemptedAt
  )
  return readPublication(db, environment, scheduleKey)
}

function syncPublishedRow(db, { ctx, target, environment, meta, now }) {
  const existing = readPublication(db, environment, target.scheduleKey)
  const revision = Number(meta?.revision ?? existing?.revision ?? 0)
  const contentHash = meta?.contentHash ?? existing?.content_hash ?? target.draftHash
  const publishedAt = meta?.publishedAt ?? existing?.published_at ?? now
  return savePublishSuccess(db, {
    timetableId: ctx.timetableId,
    kind: target.kind,
    environment,
    scheduleKey: target.scheduleKey,
    sectionId: target.sectionId ?? existing?.section_id ?? null,
    teacherId: target.teacherId ?? existing?.teacher_id ?? null,
    revision,
    contentHash,
    publishedAt,
    attemptedAt: now
  })
}

function saveUnpublishedSuccess(
  db,
  {
    timetableId,
    kind,
    environment,
    scheduleKey,
    revision,
    contentHash,
    publishedAt,
    attemptedAt
  }
) {
  const existing = readPublication(db, environment, scheduleKey)
  if (existing) {
    db.prepare(
      `UPDATE publications
       SET status = 'draft',
           revision = ?,
           content_hash = ?,
           published_at = ?,
           last_attempt_at = ?,
           last_error = NULL
       WHERE id = ?`
    ).run(revision, contentHash, publishedAt, attemptedAt, existing.id)
  } else {
    db.prepare(
      `INSERT INTO publications
         (timetable_id, kind, environment, schedule_key, section_id, teacher_id,
          status, content_hash, revision, published_at, last_attempt_at, last_error)
       VALUES (?, ?, ?, ?, NULL, NULL, 'draft', ?, ?, ?, ?, NULL)`
    ).run(
      timetableId,
      kind,
      environment,
      scheduleKey,
      contentHash,
      revision,
      publishedAt,
      attemptedAt
    )
  }
  return readPublication(db, environment, scheduleKey)
}

function syncUnpublishedRow(db, { timetableId, kind, environment, scheduleKey, meta, now }) {
  const existing = readPublication(db, environment, scheduleKey)
  const contentHash = meta?.contentHash ?? existing?.content_hash ?? null
  const publishedAt = meta?.publishedAt ?? existing?.published_at ?? now
  return saveUnpublishedSuccess(db, {
    timetableId,
    kind,
    environment,
    scheduleKey,
    revision: Number(meta?.revision ?? existing?.revision ?? 0),
    contentHash,
    publishedAt,
    attemptedAt: now
  })
}

function recordFailure(
  db,
  { timetableId, kind, environment, scheduleKey, sectionId = null, teacherId = null, error, attemptedAt }
) {
  const existing = readPublication(db, environment, scheduleKey)
  if (existing) {
    // Keep a published row (and any row that was ever pushed) intact; only
    // record the failed attempt. Rows that never reached the server become failed.
    db.prepare(
      `UPDATE publications
       SET last_attempt_at = ?,
           last_error = ?,
           status = CASE
             WHEN status = 'published' OR revision > 0 THEN status
             ELSE 'failed'
           END
       WHERE id = ?`
    ).run(attemptedAt, error, existing.id)
  } else {
    db.prepare(
      `INSERT INTO publications
         (timetable_id, kind, environment, schedule_key, section_id, teacher_id,
          status, content_hash, revision, published_at, last_attempt_at, last_error)
       VALUES (?, ?, ?, ?, ?, ?, 'failed', NULL, 0, NULL, ?, ?)
       ON CONFLICT(environment, schedule_key) DO UPDATE SET
         last_attempt_at = excluded.last_attempt_at,
         last_error = excluded.last_error,
         status = CASE
           WHEN publications.status = 'published' OR publications.revision > 0
             THEN publications.status
           ELSE 'failed'
         END`
    ).run(
      timetableId,
      kind,
      environment,
      scheduleKey,
      sectionId,
      teacherId,
      attemptedAt,
      error
    )
  }
  return readPublication(db, environment, scheduleKey)
}

function retryOptionsOf(options = {}) {
  return {
    attempts: options.retryAttempts,
    baseDelayMs: options.retryBaseDelayMs,
    maxDelayMs: options.retryMaxDelayMs,
    sleep: options.sleep,
    isCancelled: options.isCancelled
  }
}

function failureResult(
  db,
  {
    timetableId,
    kind,
    environment,
    scheduleKey,
    sectionId = null,
    teacherId = null,
    action,
    now,
    error
  }
) {
  const message = classifyPublishError(error)
  const row = recordFailure(db, {
    timetableId,
    kind,
    environment,
    scheduleKey,
    sectionId,
    teacherId,
    error: message,
    attemptedAt: now
  })
  writePublishLog(db, {
    action,
    scheduleKey,
    result: 'failed',
    detail: {
      environment,
      kind,
      timetable_id: timetableId,
      revision: row?.revision ?? null,
      error: message
    }
  })
  return resultOf({ kind, scheduleKey }, action, 'failed', {
    revision: row?.revision ?? null,
    content_hash: row?.content_hash ?? null,
    error: message
  })
}

async function publishTarget(db, store, ctx, target, options, action) {
  const { environment, confirmWarnings, now } = options
  const retry = retryOptionsOf(options)
  let meta
  try {
    meta = await withPublishRetry(
      () => store.getMeta(target.kind, target.scheduleKey),
      retry
    )
  } catch (error) {
    return failureResult(db, {
      timetableId: ctx.timetableId,
      kind: target.kind,
      environment,
      scheduleKey: target.scheduleKey,
      sectionId: target.sectionId,
      teacherId: target.teacherId,
      action,
      now,
      error
    })
  }

  let currentMeta = meta
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    // Idempotent skip: server already has this exact content published.
    if (
      currentMeta &&
      currentMeta.isPublished === true &&
      currentMeta.contentHash === target.draftHash
    ) {
      const row = syncPublishedRow(db, { ctx, target, environment, meta: currentMeta, now })
      writePublishLog(db, {
        action,
        scheduleKey: target.scheduleKey,
        result: 'skipped',
        detail: {
          environment,
          kind: target.kind,
          timetable_id: ctx.timetableId,
          revision: currentMeta.revision,
          reason: 'content already published'
        }
      })
      return resultOf(target, action, 'skipped', {
        revision: currentMeta.revision,
        content_hash: row?.content_hash ?? currentMeta.contentHash
      })
    }

    if (attempt === 0) {
      const blockedIssues = ctx.blockedByKey.get(target.scheduleKey) ?? []
      if (blockedIssues.length) {
        const local = readPublication(db, environment, target.scheduleKey)
        writePublishLog(db, {
          action,
          scheduleKey: target.scheduleKey,
          result: 'blocked',
          detail: {
            environment,
            kind: target.kind,
            timetable_id: ctx.timetableId,
            error_count: blockedIssues.length
          }
        })
        return resultOf(target, action, 'blocked', {
          revision: local?.revision ?? currentMeta?.revision ?? null,
          content_hash: local?.content_hash ?? currentMeta?.contentHash ?? null,
          issues: blockedIssues
        })
      }
      if (ctx.warnings.length && !confirmWarnings) {
        const local = readPublication(db, environment, target.scheduleKey)
        writePublishLog(db, {
          action,
          scheduleKey: target.scheduleKey,
          result: 'needs_confirmation',
          detail: {
            environment,
            kind: target.kind,
            timetable_id: ctx.timetableId,
            warning_count: ctx.warnings.length
          }
        })
        return resultOf(target, action, 'needs_confirmation', {
          revision: local?.revision ?? currentMeta?.revision ?? null,
          content_hash: local?.content_hash ?? currentMeta?.contentHash ?? null,
          warnings: ctx.warnings
        })
      }
    }

    const remoteRevision = currentMeta ? Number(currentMeta.revision ?? 0) : null
    const nextRevision = currentMeta ? remoteRevision + 1 : 1
    let document
    try {
      document = withPublishMetadata(target.content, {
        isPublished: true,
        revision: nextRevision,
        publishedAt: now
      })
    } catch (error) {
      return failureResult(db, {
        timetableId: ctx.timetableId,
        kind: target.kind,
        environment,
        scheduleKey: target.scheduleKey,
        sectionId: target.sectionId,
        teacherId: target.teacherId,
        action,
        now,
        error
      })
    }

    let response
    try {
      response = await withPublishRetry(
        () =>
          store.upsert(target.kind, document, {
            expectedRevision: currentMeta ? remoteRevision : null
          }),
        retry
      )
    } catch (error) {
      return failureResult(db, {
        timetableId: ctx.timetableId,
        kind: target.kind,
        environment,
        scheduleKey: target.scheduleKey,
        sectionId: target.sectionId,
        teacherId: target.teacherId,
        action,
        now,
        error
      })
    }

    if (response && response.ok) {
      const row = savePublishSuccess(db, {
        timetableId: ctx.timetableId,
        kind: target.kind,
        environment,
        scheduleKey: target.scheduleKey,
        sectionId: target.sectionId,
        teacherId: target.teacherId,
        revision: nextRevision,
        contentHash: document.contentHash,
        publishedAt: now,
        attemptedAt: now
      })
      const label = action === 'republish' ? 'republished' : 'published'
      writePublishLog(db, {
        action,
        scheduleKey: target.scheduleKey,
        result: label,
        detail: {
          environment,
          kind: target.kind,
          timetable_id: ctx.timetableId,
          revision: nextRevision,
          content_hash: document.contentHash
        }
      })
      return resultOf(target, action, label, {
        revision: nextRevision,
        content_hash: row?.content_hash ?? document.contentHash
      })
    }

    // Revision conflict: another machine wrote first. Refresh and retry.
    try {
      currentMeta = await withPublishRetry(
        () => store.getMeta(target.kind, target.scheduleKey),
        retry
      )
    } catch (error) {
      return failureResult(db, {
        timetableId: ctx.timetableId,
        kind: target.kind,
        environment,
        scheduleKey: target.scheduleKey,
        sectionId: target.sectionId,
        teacherId: target.teacherId,
        action,
        now,
        error
      })
    }
  }

  return failureResult(db, {
    timetableId: ctx.timetableId,
    kind: target.kind,
    environment,
    scheduleKey: target.scheduleKey,
    sectionId: target.sectionId,
    teacherId: target.teacherId,
    action,
    now,
    error: new Error('Another machine changed this schedule at the same time. Try again.')
  })
}

/** Publish one section to the selected environment. */
export async function publishSection(db, store, timetableId, sectionId, options = {}) {
  const environment = resolveEnvironment(options.environment)
  const id = requireId(timetableId, 'Timetable')
  const ctx = prepareContext(db, id)
  let target
  try {
    target = makeTarget(ctx, 'section', sectionId)
  } catch (error) {
    if (error?.userMessage) throw error
    const message = sanitizeStoreError(error)
    writePublishLog(db, {
      action: 'publish',
      scheduleKey: null,
      result: 'blocked',
      detail: { environment, kind: 'section', timetable_id: id, error: message }
    })
    return resultOf(
      { kind: 'section', scheduleKey: null },
      'publish',
      'blocked',
      { error: message, issues: ctx.errors }
    )
  }
  return publishTarget(
    db,
    store,
    ctx,
    target,
    {
      environment,
      confirmWarnings: Boolean(options.confirmWarnings),
      now: resolveNow(options.now),
      ...retryOptionsOf(options)
    },
    'publish'
  )
}

/** Publish one teacher to the selected environment. */
export async function publishTeacher(db, store, timetableId, teacherId, options = {}) {
  const environment = resolveEnvironment(options.environment)
  const id = requireId(timetableId, 'Timetable')
  const ctx = prepareContext(db, id)
  let target
  try {
    target = makeTarget(ctx, 'teacher', teacherId)
  } catch (error) {
    if (error?.userMessage) throw error
    const message = sanitizeStoreError(error)
    writePublishLog(db, {
      action: 'publish',
      scheduleKey: null,
      result: 'blocked',
      detail: { environment, kind: 'teacher', timetable_id: id, error: message }
    })
    return resultOf(
      { kind: 'teacher', scheduleKey: null },
      'publish',
      'blocked',
      { error: message, issues: ctx.errors }
    )
  }
  return publishTarget(
    db,
    store,
    ctx,
    target,
    {
      environment,
      confirmWarnings: Boolean(options.confirmWarnings),
      now: resolveNow(options.now),
      ...retryOptionsOf(options)
    },
    'publish'
  )
}

/** Withdraw a schedule from the server. Idempotent when already unpublished. */
export async function unpublishSchedule(db, store, params = {}) {
  const timetableId = requireId(params.timetableId, 'Timetable')
  const kind = resolveKind(params.kind)
  const scheduleKey = resolveScheduleKey(params.scheduleKey)
  const environment = resolveEnvironment(params.environment)
  const now = resolveNow(params.now)
  if (!db.prepare('SELECT id FROM timetables WHERE id = ?').get(timetableId)) {
    fail('That timetable no longer exists.')
  }
  const existing = readPublication(db, environment, scheduleKey)
  const target = {
    kind,
    scheduleKey,
    sectionId: existing?.section_id ?? null,
    teacherId: existing?.teacher_id ?? null
  }

  const retry = retryOptionsOf(params)
  let meta
  try {
    meta = await withPublishRetry(() => store.getMeta(kind, scheduleKey), retry)
  } catch (error) {
    return failureResult(db, {
      timetableId,
      kind,
      environment,
      scheduleKey,
      sectionId: target.sectionId,
      teacherId: target.teacherId,
      action: 'unpublish',
      now,
      error
    })
  }

  let currentMeta = meta
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    if (!currentMeta) {
      writePublishLog(db, {
        action: 'unpublish',
        scheduleKey,
        result: 'skipped',
        detail: {
          environment,
          kind,
          timetable_id: timetableId,
          reason: 'no server document'
        }
      })
      return resultOf(target, 'unpublish', 'skipped', {
        revision: existing?.revision ?? null,
        content_hash: existing?.content_hash ?? null
      })
    }

    if (currentMeta.isPublished === false) {
      const row = syncUnpublishedRow(db, {
        timetableId,
        kind,
        environment,
        scheduleKey,
        meta: currentMeta,
        now
      })
      writePublishLog(db, {
        action: 'unpublish',
        scheduleKey,
        result: 'skipped',
        detail: {
          environment,
          kind,
          timetable_id: timetableId,
          revision: currentMeta.revision,
          reason: 'already unpublished'
        }
      })
      return resultOf(target, 'unpublish', 'skipped', {
        revision: currentMeta.revision,
        content_hash: row?.content_hash ?? currentMeta.contentHash
      })
    }

    const remoteRevision = Number(currentMeta.revision ?? 0)
    const nextRevision = remoteRevision + 1
    let response
    try {
      response = await withPublishRetry(
        () =>
          store.setPublished(
            kind,
            scheduleKey,
            { isPublished: false, revision: nextRevision, publishedAt: now },
            { expectedRevision: remoteRevision }
          ),
        retry
      )
    } catch (error) {
      return failureResult(db, {
        timetableId,
        kind,
        environment,
        scheduleKey,
        sectionId: target.sectionId,
        teacherId: target.teacherId,
        action: 'unpublish',
        now,
        error
      })
    }

    if (response && response.ok) {
      const row = saveUnpublishedSuccess(db, {
        timetableId,
        kind,
        environment,
        scheduleKey,
        revision: nextRevision,
        contentHash: currentMeta.contentHash ?? existing?.content_hash ?? null,
        publishedAt: now,
        attemptedAt: now
      })
      writePublishLog(db, {
        action: 'unpublish',
        scheduleKey,
        result: 'unpublished',
        detail: {
          environment,
          kind,
          timetable_id: timetableId,
          revision: nextRevision
        }
      })
      return resultOf(target, 'unpublish', 'unpublished', {
        revision: nextRevision,
        content_hash: row?.content_hash ?? currentMeta.contentHash ?? null
      })
    }

    try {
      currentMeta = await withPublishRetry(() => store.getMeta(kind, scheduleKey), retry)
    } catch (error) {
      return failureResult(db, {
        timetableId,
        kind,
        environment,
        scheduleKey,
        sectionId: target.sectionId,
        teacherId: target.teacherId,
        action: 'unpublish',
        now,
        error
      })
    }
  }

  return failureResult(db, {
    timetableId,
    kind,
    environment,
    scheduleKey,
    sectionId: target.sectionId,
    teacherId: target.teacherId,
    action: 'unpublish',
    now,
    error: new Error('Another machine changed this schedule at the same time. Try again.')
  })
}

/** Publish an unpublished / changed schedule again. */
export async function republishSchedule(db, store, params = {}) {
  const timetableId = requireId(params.timetableId, 'Timetable')
  const kind = resolveKind(params.kind)
  const scheduleKey = resolveScheduleKey(params.scheduleKey)
  const environment = resolveEnvironment(params.environment)
  const now = resolveNow(params.now)
  const ctx = prepareContext(db, timetableId)
  const target = findDraftTargetByKey(ctx, kind, scheduleKey)
  if (!target) {
    const message = 'This schedule is no longer in the draft timetable.'
    writePublishLog(db, {
      action: 'republish',
      scheduleKey,
      result: 'blocked',
      detail: { environment, kind, timetable_id: timetableId, error: message }
    })
    return resultOf({ kind, scheduleKey }, 'republish', 'blocked', { error: message })
  }
  return publishTarget(
    db,
    store,
    ctx,
    target,
    {
      environment,
      confirmWarnings: Boolean(params.confirmWarnings),
      now,
      ...retryOptionsOf(params)
    },
    'republish'
  )
}

function summarizeResults(results) {
  const summary = {
    total: results.length,
    published: 0,
    republished: 0,
    unpublished: 0,
    skipped: 0,
    failed: 0,
    blocked: 0,
    needs_confirmation: 0,
    cancelled: 0
  }
  for (const entry of results) {
    if (Object.prototype.hasOwnProperty.call(summary, entry.result)) {
      summary[entry.result] += 1
    }
  }
  return summary
}

async function executeBulk(items, { concurrency, isCancelled, work, cancelledResult }) {
  const results = new Array(items.length)
  let nextIndex = 0
  const lane = async () => {
    while (true) {
      if (isCancelled()) return
      const index = nextIndex
      nextIndex += 1
      if (index >= items.length) return
      results[index] = await work(items[index], index)
    }
  }
  const laneCount = Math.min(concurrency, Math.max(1, items.length))
  await Promise.all(Array.from({ length: laneCount }, () => lane()))
  for (let index = 0; index < items.length; index += 1) {
    if (!results[index]) results[index] = cancelledResult(items[index])
  }
  return results
}

function bulkBlockedResult(db, item, action, environment, timetableId) {
  const message = item.buildError || 'This schedule could not be built from the current draft.'
  const target = {
    kind: item.kind,
    scheduleKey: item.scheduleKey ?? null,
    sectionId: item.sectionId ?? null,
    teacherId: item.teacherId ?? null
  }
  writePublishLog(db, {
    action,
    scheduleKey: target.scheduleKey,
    result: 'blocked',
    detail: {
      environment,
      kind: item.kind,
      timetable_id: timetableId,
      error: message
    }
  })
  return resultOf(target, action, 'blocked', { error: message })
}

function finishBulk(db, {
  action,
  timetableId,
  environment,
  items,
  results,
  wasCancelled
}) {
  const summary = summarizeResults(results)
  const cancelled = Boolean(wasCancelled || summary.cancelled > 0)
  if (cancelled) {
    writePublishLog(db, {
      action: `${action}_bulk`,
      scheduleKey: null,
      result: 'cancelled',
      detail: {
        environment,
        timetable_id: timetableId,
        total: items.length,
        cancelled: summary.cancelled
      }
    })
  }
  return {
    timetable_id: timetableId,
    environment,
    action,
    cancelled,
    total: items.length,
    results,
    summary
  }
}

/** Publish every section and used teacher in a timetable, limited concurrency. */
export async function publishAll(db, store, timetableId, options = {}) {
  const environment = resolveEnvironment(options.environment)
  const id = requireId(timetableId, 'Timetable')
  const now = resolveNow(options.now)
  const ctx = prepareContext(db, id)
  const usedTeacherIds = teacherIdsUsedInSnapshot(ctx.snapshot)

  let items = []
  for (const section of ctx.snapshot.sections) {
    items.push(tryMakeTarget(ctx, 'section', section.id))
  }
  for (const teacher of ctx.snapshot.teachers) {
    if (usedTeacherIds.has(String(teacher.id))) {
      items.push(tryMakeTarget(ctx, 'teacher', teacher.id))
    }
  }

  if (options.retryFailed) {
    const failedKeys = new Set(
      db
        .prepare(
          `SELECT schedule_key FROM publications
           WHERE timetable_id = ? AND environment = ?
             AND (last_error IS NOT NULL OR status = 'failed')`
        )
        .all(id, environment)
        .map((row) => row.schedule_key)
    )
    items = items.filter((item) => item.scheduleKey && failedKeys.has(item.scheduleKey))
  }

  const workOptions = {
    environment,
    confirmWarnings: Boolean(options.confirmWarnings),
    now,
    ...retryOptionsOf(options)
  }
  const work = async (item) => {
    if (!item.content) return bulkBlockedResult(db, item, 'publish', environment, id)
    return publishTarget(db, store, ctx, item, workOptions, 'publish')
  }
  const results = await executeBulk(items, {
    concurrency: resolveConcurrency(options.concurrency),
    isCancelled: () => Boolean(typeof options.isCancelled === 'function' && options.isCancelled()),
    work,
    cancelledResult: (item) =>
      resultOf(
        { kind: item.kind, scheduleKey: item.scheduleKey ?? null },
        'publish',
        'cancelled'
      )
  })
  return finishBulk(db, {
    action: 'publish',
    timetableId: id,
    environment,
    items,
    results,
    wasCancelled: typeof options.isCancelled === 'function' && options.isCancelled()
  })
}

/** Republish every unpublished schedule that still exists in the draft. */
export async function republishAll(db, store, timetableId, options = {}) {
  const environment = resolveEnvironment(options.environment)
  const id = requireId(timetableId, 'Timetable')
  const now = resolveNow(options.now)
  const ctx = prepareContext(db, id)

  let rows = db
    .prepare(
      `SELECT * FROM publications
       WHERE timetable_id = ? AND environment = ?
         AND revision > 0 AND status != 'published'`
    )
    .all(id, environment)
  if (options.retryFailed) {
    rows = rows.filter((row) => row.last_error || row.status === 'failed')
  }

  const items = rows.map((row) => {
    const target = findDraftTargetByKey(ctx, row.kind, row.schedule_key)
    if (target) return target
    return {
      kind: row.kind,
      scheduleKey: row.schedule_key,
      sectionId: row.kind === 'section' ? row.section_id : null,
      teacherId: row.kind === 'teacher' ? row.teacher_id : null,
      content: null,
      draftHash: null,
      buildError: 'This schedule is no longer in the draft timetable.'
    }
  })

  const workOptions = {
    environment,
    confirmWarnings: Boolean(options.confirmWarnings),
    now,
    ...retryOptionsOf(options)
  }
  const work = async (item) => {
    if (!item.content) return bulkBlockedResult(db, item, 'republish', environment, id)
    return publishTarget(db, store, ctx, item, workOptions, 'republish')
  }
  const results = await executeBulk(items, {
    concurrency: resolveConcurrency(options.concurrency),
    isCancelled: () => Boolean(typeof options.isCancelled === 'function' && options.isCancelled()),
    work,
    cancelledResult: (item) =>
      resultOf(
        { kind: item.kind, scheduleKey: item.scheduleKey ?? null },
        'republish',
        'cancelled'
      )
  })
  return finishBulk(db, {
    action: 'republish',
    timetableId: id,
    environment,
    items,
    results,
    wasCancelled: typeof options.isCancelled === 'function' && options.isCancelled()
  })
}

/** Unpublish every published schedule for a timetable in the environment. */
export async function unpublishAll(db, store, timetableId, options = {}) {
  const environment = resolveEnvironment(options.environment)
  const id = requireId(timetableId, 'Timetable')
  const now = resolveNow(options.now)
  if (!db.prepare('SELECT id FROM timetables WHERE id = ?').get(id)) {
    fail('That timetable no longer exists.')
  }

  let rows = db
    .prepare(
      `SELECT * FROM publications
       WHERE timetable_id = ? AND environment = ? AND status = 'published'`
    )
    .all(id, environment)
  if (options.retryFailed) {
    rows = rows.filter((row) => row.last_error || row.status === 'failed')
  }
  const items = rows.map((row) => ({
    kind: row.kind,
    scheduleKey: row.schedule_key,
    sectionId: row.section_id ?? null,
    teacherId: row.teacher_id ?? null
  }))

  const work = async (item) =>
    unpublishSchedule(db, store, {
      timetableId: id,
      kind: item.kind,
      scheduleKey: item.scheduleKey,
      environment,
      now,
      ...retryOptionsOf(options)
    })
  const results = await executeBulk(items, {
    concurrency: resolveConcurrency(options.concurrency),
    isCancelled: () => Boolean(typeof options.isCancelled === 'function' && options.isCancelled()),
    work,
    cancelledResult: (item) =>
      resultOf(
        { kind: item.kind, scheduleKey: item.scheduleKey ?? null },
        'unpublish',
        'cancelled'
      )
  })
  return finishBulk(db, {
    action: 'unpublish',
    timetableId: id,
    environment,
    items,
    results,
    wasCancelled: typeof options.isCancelled === 'function' && options.isCancelled()
  })
}

export function listPublishLog(db, limit = 100) {
  const parsed = Number(limit)
  const count = Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, 500) : 100
  return db.prepare('SELECT * FROM publish_log ORDER BY id DESC LIMIT ?').all(count)
}

function parseLogDetail(raw) {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * publish:history — publish_log with filters, newest first.
 * Filters: { action, result, environment, kind, search, from, to, limit, offset }
 * `from`/`to` are YYYY-MM-DD dates compared with the UTC date part of `at`.
 */
export function queryPublishLog(db, options = {}) {
  const filters = options && typeof options === 'object' ? options : {}
  const parsedLimit = Number(filters.limit)
  const limit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 500) : 100
  const parsedOffset = Number(filters.offset)
  const offset = Number.isInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0
  const action = String(filters.action ?? '').trim()
  const result = String(filters.result ?? '').trim()
  const environment = String(filters.environment ?? '').trim()
  const kind = String(filters.kind ?? '').trim()
  const search = String(filters.search ?? '').trim().toLowerCase()
  const from = String(filters.from ?? '').trim()
  const to = String(filters.to ?? '').trim()

  const rows = db.prepare('SELECT * FROM publish_log ORDER BY id DESC').all()
  const entries = []
  for (const row of rows) {
    const detail = parseLogDetail(row.detail)
    const entry = {
      id: row.id,
      at: row.at,
      action: row.action,
      schedule_key: row.schedule_key ?? null,
      result: row.result ?? null,
      detail,
      environment: detail.environment ?? null,
      kind: detail.kind ?? null,
      timetable_id: detail.timetable_id ?? null,
      revision: detail.revision ?? null,
      content_hash: detail.content_hash ?? null,
      error: detail.error ?? null,
      reason: detail.reason ?? null
    }
    if (action === 'bulk') {
      if (!String(entry.action).endsWith('_bulk')) continue
    } else if (action && entry.action !== action) {
      continue
    }
    if (result && entry.result !== result) continue
    if (environment && entry.environment !== environment) continue
    if (kind && entry.kind !== kind) continue
    if (from || to) {
      const datePart = String(entry.at ?? '').slice(0, 10)
      if (from && datePart < from) continue
      if (to && datePart > to) continue
    }
    if (search) {
      const haystack = [
        entry.action,
        entry.result,
        entry.schedule_key,
        entry.environment,
        entry.kind,
        entry.error,
        entry.reason
      ]
        .map((value) => String(value ?? ''))
        .join(' ')
        .toLowerCase()
      if (!haystack.includes(search)) continue
    }
    entries.push(entry)
  }
  const total = entries.length
  return {
    entries: entries.slice(offset, offset + limit),
    total,
    limit,
    offset
  }
}
