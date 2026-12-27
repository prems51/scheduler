// publishVerifyApi.js — "Verify with server" and safe drift fixes.
// No Electron imports; the IPC layer and tests drive the same functions.

import { buildSectionDoc, buildTeacherDoc } from '../../desktop-shared/publishPayload.js'
import { classifyServerDrift } from '../../desktop-shared/publishVerify.js'
import { buildPublishSnapshot } from './identityApi.js'
import { teacherIdsUsedInSnapshot } from './publishPayloads.js'
import { classifyPublishError } from './publishErrors.js'
import { republishSchedule, unpublishSchedule } from './publishService.js'
import { fail, requireId, UserError } from './validators.js'

const ENVIRONMENTS = ['test', 'production']
const FIX_ACTIONS = ['republish', 'adopt_server', 'unpublish_remote', 'forget_local']

function resolveEnvironment(value) {
  if (value === undefined || value === null || value === '') return 'test'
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

function draftKeysOf(snapshot) {
  const keys = []
  const labels = new Map()
  for (const section of snapshot.sections ?? []) {
    try {
      const content = buildSectionDoc(snapshot, section.id)
      if (content.scheduleKey) {
        keys.push({ kind: 'section', scheduleKey: content.scheduleKey })
        labels.set(content.scheduleKey, `Sem ${section.semester}-${section.name}`)
      }
    } catch {
      // Unbuildable draft rows have no schedule key.
    }
  }
  const usedTeachers = teacherIdsUsedInSnapshot(snapshot)
  for (const teacher of snapshot.teachers ?? []) {
    if (!usedTeachers.has(String(teacher.id))) continue
    try {
      const content = buildTeacherDoc(snapshot, teacher.id)
      if (content.scheduleKey) {
        keys.push({ kind: 'teacher', scheduleKey: content.scheduleKey })
        labels.set(content.scheduleKey, `${teacher.code} - ${teacher.name}`)
      }
    } catch {
      // Unbuildable draft rows have no schedule key.
    }
  }
  return { keys, labels }
}

function readCollegeAndYear(db, timetableId) {
  const year = db.prepare('SELECT academic_year FROM timetables WHERE id = ?').get(timetableId)
  const college = db
    .prepare("SELECT value FROM app_settings WHERE key = 'college_code'")
    .get()
  return {
    academicYear: String(year?.academic_year ?? '').trim(),
    collegeCode: String(college?.value ?? '').trim().toUpperCase()
  }
}

function logFix(db, { timetableId, environment, kind, scheduleKey, action, result }) {
  db.prepare(
    `INSERT INTO publish_log (action, schedule_key, result, detail)
     VALUES ('verify_fix', ?, ?, ?)`
  ).run(
    scheduleKey,
    result,
    JSON.stringify({ environment, kind, timetable_id: timetableId, fix: action })
  )
}

/** publish:verify — compare server meta with local publication rows. */
export async function verifyWithServer(db, store, timetableId, environmentValue) {
  const id = requireId(timetableId, 'Timetable')
  const environment = resolveEnvironment(environmentValue)
  const snapshot = buildPublishSnapshot(db, id)
  const { collegeCode, academicYear } = readCollegeAndYear(db, id)
  const localRows = db
    .prepare('SELECT * FROM publications WHERE timetable_id = ? AND environment = ?')
    .all(id, environment)

  let server
  try {
    const [sections, teachers] = await Promise.all([
      store.listKeys('section'),
      store.listKeys('teacher')
    ])
    server = { section: sections, teacher: teachers }
  } catch (error) {
    throw new UserError(classifyPublishError(error))
  }

  const { keys: draftKeys, labels } = draftKeysOf(snapshot)
  const report = classifyServerDrift({
    localRows,
    draftKeys,
    server,
    collegeCode,
    academicYear,
    labels
  })

  return {
    timetable_id: id,
    environment,
    college_code: collegeCode || null,
    academic_year: academicYear || null,
    ...report
  }
}

/** publish:verify-fix — apply one safe fix offered by verifyWithServer. */
export async function applyServerFix(db, store, params = {}) {
  const timetableId = requireId(params.timetableId, 'Timetable')
  const environment = resolveEnvironment(params.environment)
  const kind = resolveKind(params.kind)
  const scheduleKey = String(params.scheduleKey ?? '').trim()
  if (!scheduleKey) fail('Schedule key is required.')
  const action = String(params.action ?? '').trim()
  if (!FIX_ACTIONS.includes(action)) {
    fail('Verify fix must be "republish", "adopt_server", "unpublish_remote" or "forget_local".')
  }
  if (!db.prepare('SELECT id FROM timetables WHERE id = ?').get(timetableId)) {
    fail('That timetable no longer exists.')
  }

  if (action === 'republish') {
    const result = await republishSchedule(db, store, {
      timetableId,
      kind,
      scheduleKey,
      environment,
      confirmWarnings: Boolean(params.confirmWarnings),
      now: params.now
    })
    logFix(db, {
      timetableId,
      environment,
      kind,
      scheduleKey,
      action,
      result: result.result
    })
    return { action, kind, schedule_key: scheduleKey, result }
  }

  if (action === 'unpublish_remote') {
    const result = await unpublishSchedule(db, store, {
      timetableId,
      kind,
      scheduleKey,
      environment,
      now: params.now
    })
    logFix(db, {
      timetableId,
      environment,
      kind,
      scheduleKey,
      action,
      result: result.result
    })
    return { action, kind, schedule_key: scheduleKey, result }
  }

  if (action === 'adopt_server') {
    let meta
    try {
      meta = await store.getMeta(kind, scheduleKey)
    } catch (error) {
      throw new UserError(classifyPublishError(error))
    }
    if (!meta) {
      fail('The server has no document for this schedule. Run Verify with server again.')
    }
    const existing = db
      .prepare('SELECT * FROM publications WHERE environment = ? AND schedule_key = ?')
      .get(environment, scheduleKey)
    const published = Boolean(meta.isPublished && meta.contentHash)
    db.prepare(
      `INSERT INTO publications
         (timetable_id, kind, environment, schedule_key, section_id, teacher_id,
          status, content_hash, revision, published_at, last_attempt_at, last_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
       ON CONFLICT(environment, schedule_key) DO UPDATE SET
         timetable_id = excluded.timetable_id,
         kind = excluded.kind,
         status = excluded.status,
         content_hash = excluded.content_hash,
         revision = excluded.revision,
         published_at = excluded.published_at,
         last_error = NULL`
    ).run(
      timetableId,
      kind,
      environment,
      scheduleKey,
      existing?.section_id ?? null,
      existing?.teacher_id ?? null,
      published ? 'published' : 'draft',
      meta.contentHash ?? null,
      Number(meta.revision ?? 0),
      meta.publishedAt ?? null
    )
    logFix(db, {
      timetableId,
      environment,
      kind,
      scheduleKey,
      action,
      result: 'adopted'
    })
    const local = db
      .prepare('SELECT * FROM publications WHERE environment = ? AND schedule_key = ?')
      .get(environment, scheduleKey)
    return { action, kind, schedule_key: scheduleKey, local }
  }

  // forget_local: clear the local published record when the server has none.
  const result = db
    .prepare(
      `UPDATE publications
       SET status = 'draft', revision = 0, content_hash = NULL, published_at = NULL, last_error = NULL
       WHERE environment = ? AND schedule_key = ?`
    )
    .run(environment, scheduleKey)
  logFix(db, {
    timetableId,
    environment,
    kind,
    scheduleKey,
    action,
    result: 'forgotten'
  })
  return {
    action,
    kind,
    schedule_key: scheduleKey,
    cleared: Number(result.changes)
  }
}
