import { buildSectionDoc, buildTeacherDoc } from '../../desktop-shared/publishPayload.js'
import { validatePublishReadiness } from '../../desktop-shared/publishValidation.js'
import { PUBLISH_STATUS_VALUES, deriveScheduleStatus } from '../../desktop-shared/publishStatus.js'
import { buildPublishSnapshot } from './identityApi.js'
import { contentHashOf } from './publishHash.js'
import { buildKeyIndex, mapIssuesToScheduleKeys } from './publishIssues.js'
import { teacherIdsUsedInSnapshot } from './publishPayloads.js'
import { fail, requireId } from './validators.js'

const ENVIRONMENTS = ['test', 'production']
const cache = new Map()

function resolveEnvironment(value) {
  if (value === undefined || value === null || value === '') return 'test'
  const environment = String(value).trim().toLowerCase()
  if (!ENVIRONMENTS.includes(environment)) {
    fail('Environment must be "test" or "production".')
  }
  return environment
}

function databaseToken(db) {
  const changes = db.prepare('SELECT total_changes() AS changes').get().changes
  const dataVersion = Number(db.pragma('data_version', { simple: true }))
  return `${changes}:${dataVersion}`
}

function sectionLabel(section) {
  return `Sem ${section.semester}-${section.name}`
}

function teacherLabel(teacher) {
  return `${teacher.code} - ${teacher.name}`
}

function computeTimetablePublishStatuses(db, timetableId, environment) {
  const snapshot = buildPublishSnapshot(db, timetableId)
  const issues = validatePublishReadiness(snapshot)
  const errors = issues.filter((issue) => issue.level === 'error')
  const warnings = issues.filter((issue) => issue.level === 'warning')
  const keyIndex = buildKeyIndex(snapshot)
  const errorsByKey = mapIssuesToScheduleKeys(snapshot, errors, keyIndex)
  const warningsByKey = mapIssuesToScheduleKeys(snapshot, warnings, keyIndex)

  const publicationRows = db
    .prepare('SELECT * FROM publications WHERE environment = ?')
    .all(environment)
  const publicationByKey = new Map(
    publicationRows.map((row) => [row.schedule_key, row])
  )

  const draftEntries = []
  for (const section of snapshot.sections ?? []) {
    try {
      const content = buildSectionDoc(snapshot, section.id)
      draftEntries.push({
        kind: 'section',
        sectionId: section.id,
        teacherId: null,
        semester: Number(section.semester),
        scheduleKey: content.scheduleKey,
        draftHash: contentHashOf(content),
        label: sectionLabel(section),
        draftError: null,
        hasClasses: true,
        sectionIds: []
      })
    } catch (error) {
      draftEntries.push({
        kind: 'section',
        sectionId: section.id,
        teacherId: null,
        semester: Number(section.semester),
        scheduleKey: null,
        draftHash: null,
        label: sectionLabel(section),
        draftError: String(error?.message ?? error ?? 'Could not build section document.'),
        hasClasses: true,
        sectionIds: []
      })
    }
  }

  const usedTeacherIds = teacherIdsUsedInSnapshot(snapshot)
  const teacherSectionIds = new Map()
  for (const slot of snapshot.slots ?? []) {
    for (const teacherId of slot.teacher_ids ?? []) {
      const key = String(teacherId)
      if (!teacherSectionIds.has(key)) teacherSectionIds.set(key, new Set())
      teacherSectionIds.get(key).add(Number(slot.section_id))
    }
  }
  for (const teacher of snapshot.teachers ?? []) {
    const hasClasses = usedTeacherIds.has(String(teacher.id))
    const sectionIds = [...(teacherSectionIds.get(String(teacher.id)) ?? [])].sort(
      (left, right) => left - right
    )
    try {
      const content = buildTeacherDoc(snapshot, teacher.id)
      draftEntries.push({
        kind: 'teacher',
        sectionId: null,
        teacherId: teacher.id,
        semester: null,
        scheduleKey: content.scheduleKey,
        draftHash: contentHashOf(content),
        label: teacherLabel(teacher),
        draftError: null,
        hasClasses,
        sectionIds
      })
    } catch (error) {
      draftEntries.push({
        kind: 'teacher',
        sectionId: null,
        teacherId: teacher.id,
        semester: null,
        scheduleKey: null,
        draftHash: null,
        label: teacherLabel(teacher),
        draftError: String(error?.message ?? error ?? 'Could not build teacher document.'),
        hasClasses,
        sectionIds
      })
    }
  }

  const draftKeys = new Set(
    draftEntries.map((entry) => entry.scheduleKey).filter(Boolean)
  )
  const statuses = []

  for (const entry of draftEntries) {
    const publication = entry.scheduleKey
      ? publicationByKey.get(entry.scheduleKey) ?? null
      : null
    const entryErrors = entry.draftError
      ? [{ level: 'error', code: 'build-error', message: entry.draftError }]
      : entry.scheduleKey
        ? errorsByKey.get(entry.scheduleKey) ?? []
        : []
    const entryWarnings = entry.scheduleKey
      ? warningsByKey.get(entry.scheduleKey) ?? []
      : []
    const blocked = entryErrors.length > 0
    const derived = deriveScheduleStatus({
      draftExists: true,
      draftHash: entry.draftHash,
      publication,
      blocked
    })
    statuses.push({
      kind: entry.kind,
      schedule_key: entry.scheduleKey,
      section_id: entry.sectionId,
      teacher_id: entry.teacherId,
      semester: entry.kind === 'section' ? entry.semester : null,
      has_classes: entry.kind === 'teacher' ? entry.hasClasses : null,
      section_ids: entry.kind === 'teacher' ? entry.sectionIds : [],
      label: entry.label,
      draft_hash: entry.draftHash,
      status: derived.status,
      failed: derived.failed,
      blocked: derived.blocked,
      revision: publication ? Number(publication.revision ?? 0) : 0,
      content_hash: publication?.content_hash ?? null,
      published_at: publication?.published_at ?? null,
      last_attempt_at: publication?.last_attempt_at ?? null,
      last_error: publication?.last_error ?? null,
      errors: entryErrors,
      warnings: entryWarnings,
      issue_count: entryErrors.length + entryWarnings.length,
      draft_error: entry.draftError
    })
  }

  // Publication rows for this timetable whose section/teacher disappeared from
  // the draft stay visible as removed_from_draft while they are still published.
  for (const row of publicationRows) {
    if (Number(row.timetable_id) !== Number(timetableId)) continue
    if (draftKeys.has(row.schedule_key)) continue
    if (row.status !== 'published' || !row.content_hash) continue
    const derived = deriveScheduleStatus({
      draftExists: false,
      draftHash: null,
      publication: row,
      blocked: false
    })
    statuses.push({
      kind: row.kind,
      schedule_key: row.schedule_key,
      section_id: row.section_id ?? null,
      teacher_id: row.teacher_id ?? null,
      semester: null,
      has_classes: row.kind === 'teacher' ? false : null,
      section_ids: [],
      label: row.schedule_key,
      draft_hash: null,
      status: derived.status,
      failed: derived.failed,
      blocked: derived.blocked,
      revision: Number(row.revision ?? 0),
      content_hash: row.content_hash,
      published_at: row.published_at ?? null,
      last_attempt_at: row.last_attempt_at ?? null,
      last_error: row.last_error ?? null,
      errors: [],
      warnings: [],
      issue_count: 0,
      draft_error: null
    })
  }

  statuses.sort((a, b) => {
    const rank = (entry) => (entry.kind === 'section' ? 0 : 1)
    if (rank(a) !== rank(b)) return rank(a) - rank(b)
    const left = a.schedule_key ?? ''
    const right = b.schedule_key ?? ''
    return left.localeCompare(right)
  })

  const counts = {
    total: statuses.length,
    not_published: 0,
    published: 0,
    changes_pending: 0,
    unpublished: 0,
    removed_from_draft: 0,
    failed: 0,
    blocked: 0
  }
  for (const status of statuses) {
    counts[status.status] = (counts[status.status] ?? 0) + 1
    if (status.failed) counts.failed += 1
    if (status.blocked) counts.blocked += 1
  }
  // Ensure every derived status key exists even when zero.
  for (const statusValue of PUBLISH_STATUS_VALUES) {
    if (!(statusValue in counts)) counts[statusValue] = 0
  }

  return {
    timetable_id: Number(timetableId),
    environment,
    statuses,
    counts
  }
}

/**
 * Cached status computation for every schedule of one timetable in one
 * environment. Cache entries are invalidated automatically when the database
 * changes (SQLite total_changes + data_version), or explicitly.
 */
export function getTimetablePublishStatuses(db, timetableId, environmentValue) {
  const id = requireId(timetableId, 'Timetable')
  const environment = resolveEnvironment(environmentValue)
  const cacheKey = `${id}:${environment}`
  const token = databaseToken(db)
  const cached = cache.get(cacheKey)
  if (cached && cached.token === token) return cached.value
  const value = computeTimetablePublishStatuses(db, id, environment)
  cache.set(cacheKey, { token, value })
  return value
}

/** Uncached computation, useful for tests and diagnostics. */
export function computeTimetablePublishStatusesUncached(db, timetableId, environmentValue) {
  const id = requireId(timetableId, 'Timetable')
  const environment = resolveEnvironment(environmentValue)
  return computeTimetablePublishStatuses(db, id, environment)
}

export function invalidatePublishStatusCache(timetableId) {
  if (timetableId === undefined || timetableId === null) {
    cache.clear()
    return
  }
  const prefix = `${Number(timetableId)}:`
  for (const key of [...cache.keys()]) {
    if (key.startsWith(prefix)) cache.delete(key)
  }
}

/**
 * Read-only preview of the current draft payload for one schedule key.
 * Removed schedules return found:false instead of throwing.
 */
export function getSchedulePayloadPreview(db, timetableId, kindValue, scheduleKeyValue) {
  const id = requireId(timetableId, 'Timetable')
  const kind = String(kindValue ?? '').trim()
  if (kind !== 'section' && kind !== 'teacher') {
    fail('Publish kind must be "section" or "teacher".')
  }
  const scheduleKey = String(scheduleKeyValue ?? '').trim()
  if (!scheduleKey) fail('Schedule key is required.')
  const snapshot = buildPublishSnapshot(db, id)
  const rows = kind === 'section' ? snapshot.sections : snapshot.teachers
  for (const row of rows ?? []) {
    try {
      const content =
        kind === 'section'
          ? buildSectionDoc(snapshot, row.id)
          : buildTeacherDoc(snapshot, row.id)
      if (content.scheduleKey === scheduleKey) {
        return {
          kind,
          schedule_key: scheduleKey,
          found: true,
          payload: content,
          content_hash: contentHashOf(content)
        }
      }
    } catch {
      // skip unbuildable rows
    }
  }
  return {
    kind,
    schedule_key: scheduleKey,
    found: false,
    payload: null,
    content_hash: null,
    message: 'This schedule is no longer in the draft timetable.'
  }
}
