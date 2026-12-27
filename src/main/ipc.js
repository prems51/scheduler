import { ipcMain, safeStorage } from 'electron'
import { getDb } from './db'
import timetableCore from '../../timetable-core.js'
import { toEnvelope } from './ipcEnvelope.js'
import {
  backupInfo,
  backupNow,
  inspectRestore,
  openBackupsFolder,
  pickRestoreFile,
  restoreBackup
} from './backupApi.js'
import { setEditorDirty } from './closeState.js'
import { logError } from './logger.js'
import {
  fail,
  normalizeSubjectCode,
  requireId,
  requireText,
  optionalText,
  normalizeTeacherIds,
  slotsListBySection,
  slotsSave,
  slotsCheck,
  slotsMergeCandidates,
  slotsJoinMerge,
  slotsLeaveGroup,
  slotsBusy,
  slotsDelete
} from './slotsApi.js'
import {
  availabilityCopy,
  availabilityGet,
  availabilityMatrix,
  availabilitySave,
  availabilitySummary
} from './availabilityApi.js'
import {
  timetablesDelete,
  timetablesGet,
  timetablesList,
  timetablesSave
} from './timetableApi.js'
import { sectionsDelete, sectionsList, sectionsSave } from './sectionsApi.js'
import {
  deleteCollegeSettings,
  getCollegeSettings,
  hygieneReport,
  identityOptions,
  identityStatus,
  saveCollegeSettings,
  setAllSectionsCourseBranch,
  validatePublish
} from './identityApi.js'
import { createPublishConfig } from './publishConfig.js'
import { createMongoPublishStore, testMongoConnection } from './publishStoreMongo.js'
import { getScheduleDiff } from './publishDiffApi.js'
import {
  listPublishLog,
  queryPublishLog,
  publishAll,
  publishSection,
  publishTeacher,
  republishAll,
  republishSchedule,
  unpublishAll,
  unpublishSchedule
} from './publishService.js'
import {
  getSchedulePayloadPreview,
  getTimetablePublishStatuses
} from './publishStatusApi.js'
import { applyServerFix, verifyWithServer } from './publishVerifyApi.js'
import {
  chooseFolder,
  exportCombined,
  exportFacultyPdf,
  exportOne,
  exportSectionPdf,
  exportSingle,
  exportVenuePdf,
  modelFor,
  openFolder
} from './exportExcel'

/**
 * Every channel answers { ok: true, data } or { ok: false, error }.
 * Nothing thrown inside a handler reaches the renderer as an exception:
 * the shape itself lives in ./ipcEnvelope.js, shared with the tests that
 * drive the same envelope.
 */

function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    const response = await toEnvelope(() => fn(getDb(), ...args))
    if (!response.ok) {
      console.error(`[ipc] ${channel} failed: ${response.error}`)
    }
    return response
  })
}

// ---------- small validators ----------
// The shared ones (requireId, fail, …) live in ./slotsApi.js.

function countLabel(count, singular, plural) {
  return count === 1 ? singular : plural
}

// Electron safeStorage adapter. Connection profiles are encrypted before they
// touch app_settings; the renderer only ever receives the masked form.
const safeStorageEncryption = {
  available: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plainText) => safeStorage.encryptString(plainText).toString('base64'),
  decrypt: (cipherText) =>
    safeStorage.decryptString(Buffer.from(cipherText, 'base64'))
}

function publishConfigFor(db) {
  return createPublishConfig(db, safeStorageEncryption)
}

function resolvePublishEnvironment(db, environment) {
  const config = publishConfigFor(db)
  if (environment === undefined || environment === null || environment === '') {
    return config.getActiveEnvironment()
  }
  return String(environment).trim().toLowerCase()
}

async function withActivePublishStore(db, environment, fn) {
  const config = publishConfigFor(db)
  const env =
    environment === undefined || environment === null || environment === ''
      ? config.getActiveEnvironment()
      : String(environment).trim().toLowerCase()
  const profile = config.getProfile(env)
  if (!profile) fail(`Publish connection is not configured for ${env}.`)
  const store = createMongoPublishStore({
    connectionString: profile.connectionString,
    database: profile.database
  })
  try {
    return await fn(store, env)
  } finally {
    try {
      await store.close()
    } catch {
      // closing a failed connection must not hide the real result
    }
  }
}

const publishBulkJobs = new Map()

export function registerIpcHandlers() {
  // ---------------- Teachers ----------------
  handle('teachers:list', (db) =>
    db.prepare('SELECT id, code, name FROM teachers ORDER BY code').all()
  )

  handle('teachers:save', (db, teacher = {}) => {
    const code = requireText(teacher.code, 'Teacher code')
    const name = requireText(teacher.name, 'Teacher name')
    const duplicate = db
      .prepare('SELECT id FROM teachers WHERE code = ? COLLATE NOCASE AND id != ?')
      .get(code, Number(teacher.id) || -1)
    if (duplicate) fail(`Teacher code "${code}" already exists.`)

    if (teacher.id) {
      const id = requireId(teacher.id, 'Teacher')
      const result = db.prepare('UPDATE teachers SET code = ?, name = ? WHERE id = ?').run(code, name, id)
      if (!result.changes) fail('That teacher no longer exists.')
      return db.prepare('SELECT id, code, name FROM teachers WHERE id = ?').get(id)
    }
    const info = db.prepare('INSERT INTO teachers (code, name) VALUES (?, ?)').run(code, name)
    return db.prepare('SELECT id, code, name FROM teachers WHERE id = ?').get(info.lastInsertRowid)
  })

  handle('teachers:delete', (db, teacherId) => {
    const id = requireId(teacherId, 'Teacher')
    if (!db.prepare('SELECT id FROM teachers WHERE id = ?').get(id)) fail('That teacher no longer exists.')

    const slots = db.prepare('SELECT COUNT(*) AS count FROM slot_teachers WHERE teacher_id = ?').get(id).count
    if (slots > 0) {
      fail(`Used in ${slots} ${countLabel(slots, 'slot', 'slots')}. Remove those classes first.`)
    }
    const allocations = db
      .prepare('SELECT COUNT(*) AS count FROM allocation_teachers WHERE teacher_id = ?')
      .get(id).count
    if (allocations > 0) {
      fail(
        `Used in ${allocations} subject ${countLabel(allocations, 'allocation', 'allocations')}. Remove ${allocations === 1 ? 'it' : 'them'} first.`
      )
    }

    db.prepare('DELETE FROM teachers WHERE id = ?').run(id)
    return { id }
  })

  // ---------------- Subjects ----------------
  handle('subjects:list', (db) =>
    db.prepare('SELECT id, code, name FROM subjects ORDER BY code').all()
  )

  handle('subjects:save', (db, subject = {}) => {
    const code = normalizeSubjectCode(requireText(subject.code, 'Subject code'))
    if (!code) fail('Subject code is required.')
    const name = requireText(subject.name, 'Subject name')
    const duplicate = db
      .prepare('SELECT id FROM subjects WHERE code = ? COLLATE NOCASE AND id != ?')
      .get(code, Number(subject.id) || -1)
    if (duplicate) fail(`Subject code "${code}" already exists.`)

    if (subject.id) {
      const id = requireId(subject.id, 'Subject')
      const result = db.prepare('UPDATE subjects SET code = ?, name = ? WHERE id = ?').run(code, name, id)
      if (!result.changes) fail('That subject no longer exists.')
      return db.prepare('SELECT id, code, name FROM subjects WHERE id = ?').get(id)
    }
    const info = db.prepare('INSERT INTO subjects (code, name) VALUES (?, ?)').run(code, name)
    return db.prepare('SELECT id, code, name FROM subjects WHERE id = ?').get(info.lastInsertRowid)
  })

  handle('subjects:delete', (db, subjectId) => {
    const id = requireId(subjectId, 'Subject')
    if (!db.prepare('SELECT id FROM subjects WHERE id = ?').get(id)) fail('That subject no longer exists.')

    const slots = db.prepare('SELECT COUNT(*) AS count FROM slots WHERE subject_id = ?').get(id).count
    if (slots > 0) {
      fail(`Used in ${slots} ${countLabel(slots, 'slot', 'slots')}. Remove those classes first.`)
    }
    const allocations = db
      .prepare('SELECT COUNT(*) AS count FROM allocations WHERE subject_id = ?')
      .get(id).count
    if (allocations > 0) {
      fail(
        `Used by ${allocations} section ${countLabel(allocations, 'allocation', 'allocations')}. Remove ${allocations === 1 ? 'it' : 'them'} first.`
      )
    }

    db.prepare('DELETE FROM subjects WHERE id = ?').run(id)
    return { id }
  })

  // ---------------- Venues ----------------
  handle('venues:list', (db) =>
    db.prepare('SELECT id, code, name, kind FROM venues ORDER BY code').all()
  )

  handle('venues:save', (db, venue = {}) => {
    const code = requireText(venue.code, 'Venue code')
    const name = optionalText(venue.name)
    const kind = String(venue.kind ?? 'classroom').trim().toLowerCase()
    if (kind !== 'classroom' && kind !== 'lab') fail('Venue kind must be "classroom" or "lab".')

    const duplicate = db
      .prepare('SELECT id FROM venues WHERE code = ? COLLATE NOCASE AND id != ?')
      .get(code, Number(venue.id) || -1)
    if (duplicate) fail(`Venue code "${code}" already exists.`)

    if (venue.id) {
      const id = requireId(venue.id, 'Venue')
      const result = db
        .prepare('UPDATE venues SET code = ?, name = ?, kind = ? WHERE id = ?')
        .run(code, name, kind, id)
      if (!result.changes) fail('That venue no longer exists.')
      return db.prepare('SELECT id, code, name, kind FROM venues WHERE id = ?').get(id)
    }
    const info = db.prepare('INSERT INTO venues (code, name, kind) VALUES (?, ?, ?)').run(code, name, kind)
    return db.prepare('SELECT id, code, name, kind FROM venues WHERE id = ?').get(info.lastInsertRowid)
  })

  handle('venues:delete', (db, venueId) => {
    const id = requireId(venueId, 'Venue')
    if (!db.prepare('SELECT id FROM venues WHERE id = ?').get(id)) fail('That venue no longer exists.')

    const slots = db.prepare('SELECT COUNT(*) AS count FROM slots WHERE venue_id = ?').get(id).count
    if (slots > 0) {
      fail(`Used in ${slots} ${countLabel(slots, 'slot', 'slots')}. Move those classes first.`)
    }
    const sections = db
      .prepare('SELECT COUNT(*) AS count FROM sections WHERE default_venue_id = ?')
      .get(id).count
    if (sections > 0) {
      fail(
        `Set as the default venue of ${sections} ${countLabel(sections, 'section', 'sections')}. Change that first.`
      )
    }

    db.prepare('DELETE FROM venues WHERE id = ?').run(id)
    return { id }
  })

  // ---------------- Timetables ----------------
  handle('timetables:list', timetablesList)
  handle('timetables:get', timetablesGet)
  handle('timetables:save', timetablesSave)

  handle('timetables:delete', timetablesDelete)

  handle('timetables:duplicate', (db, timetableId, newTitle) => {
    const id = requireId(timetableId, 'Timetable')
    const title = requireText(newTitle, 'New timetable title')
    return timetableCore.duplicateTimetable(db, id, title)
  })

  handle('timetables:overview', (db, timetableId) =>
    timetableCore.dashboardOverview(db, requireId(timetableId, 'Timetable'))
  )

  // ---------------- Sections ----------------
  handle('sections:list', sectionsList)
  handle('sections:save', sectionsSave)
  handle('sections:delete', sectionsDelete)

  // ---------------- Publish identity (data layer only; no publish UI yet) ----------------
  handle('settings:get-college', (db) => getCollegeSettings(db))
  handle('settings:save-college', (db, payload) => saveCollegeSettings(db, payload))
  handle('settings:delete-college', (db) => deleteCollegeSettings(db))
  handle('identity:status', identityStatus)
  handle('identity:options', (db) => identityOptions(db))
  handle('identity:set-course-branch-all', setAllSectionsCourseBranch)
  handle('identity:hygiene', (db) => hygieneReport(db))
  handle('publish:validate', validatePublish)

  // ---------------- Publish engine (v6) ----------------
  handle('publish:settings:get', (db) => publishConfigFor(db).getSettings())
  handle('publish:settings:save-profile', (db, payload) =>
    publishConfigFor(db).saveProfile(payload)
  )
  handle('publish:settings:set-environment', (db, environment) =>
    publishConfigFor(db).setActiveEnvironment(environment)
  )
  handle('publish:settings:remove-profile', (db, environment) =>
    publishConfigFor(db).removeProfile(environment)
  )
  handle('publish:settings:test-connection', async (db, environment) => {
    const config = publishConfigFor(db)
    const env =
      environment === undefined || environment === null || environment === ''
        ? config.getActiveEnvironment()
        : environment
    const profile = config.getProfile(env)
    if (!profile) fail(`Publish connection is not configured for ${env}.`)
    const result = await testMongoConnection(profile)
    return {
      ...result,
      environment: profile.environment,
      message: `Connected to ${profile.database} (${result.latency_ms} ms).`
    }
  })

  handle('publish:statuses', (db, timetableId, environment) =>
    getTimetablePublishStatuses(
      db,
      timetableId,
      resolvePublishEnvironment(db, environment)
    )
  )

  const optionsObject = (options) =>
    options && typeof options === 'object' && !Array.isArray(options) ? options : {}

  handle('publish:section', (db, timetableId, sectionId, options) => {
    const opts = optionsObject(options)
    return withActivePublishStore(db, opts.environment, (store, environment) =>
      publishSection(db, store, timetableId, sectionId, { ...opts, environment })
    )
  })

  handle('publish:teacher', (db, timetableId, teacherId, options) => {
    const opts = optionsObject(options)
    return withActivePublishStore(db, opts.environment, (store, environment) =>
      publishTeacher(db, store, timetableId, teacherId, { ...opts, environment })
    )
  })

  handle('publish:unpublish', (db, timetableId, kind, scheduleKey, options) => {
    const opts = optionsObject(options)
    return withActivePublishStore(db, opts.environment, (store, environment) =>
      unpublishSchedule(db, store, {
        ...opts,
        timetableId,
        kind,
        scheduleKey,
        environment
      })
    )
  })

  handle('publish:republish', (db, timetableId, kind, scheduleKey, options) => {
    const opts = optionsObject(options)
    return withActivePublishStore(db, opts.environment, (store, environment) =>
      republishSchedule(db, store, {
        ...opts,
        timetableId,
        kind,
        scheduleKey,
        environment
      })
    )
  })

  handle('publish:bulk', async (db, timetableId, payload) => {
    const opts = optionsObject(payload)
    const action = String(opts.action ?? '').trim().toLowerCase()
    if (!['publish', 'unpublish', 'republish'].includes(action)) {
      fail('Bulk action must be "publish", "unpublish" or "republish".')
    }
    const jobId =
      String(opts.jobId ?? '').trim() ||
      `bulk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    const job = { cancelled: false }
    publishBulkJobs.set(jobId, job)
    try {
      const data = await withActivePublishStore(db, opts.environment, (store, environment) => {
        const runOptions = {
          ...opts,
          environment,
          isCancelled: () => job.cancelled
        }
        if (action === 'publish') return publishAll(db, store, timetableId, runOptions)
        if (action === 'unpublish') return unpublishAll(db, store, timetableId, runOptions)
        return republishAll(db, store, timetableId, runOptions)
      })
      return { ...data, job_id: jobId }
    } finally {
      publishBulkJobs.delete(jobId)
    }
  })

  handle('publish:cancel-bulk', (_db, jobId) => {
    const id = String(jobId ?? '').trim()
    if (!id) fail('Bulk job id is required.')
    const job = publishBulkJobs.get(id)
    if (job) {
      job.cancelled = true
      return { job_id: id, cancelled: true }
    }
    return { job_id: id, cancelled: false }
  })

  handle('publish:log', (db, filtersOrLimit) => {
    if (
      filtersOrLimit === undefined ||
      filtersOrLimit === null ||
      typeof filtersOrLimit === 'number'
    ) {
      return listPublishLog(db, filtersOrLimit)
    }
    return queryPublishLog(db, filtersOrLimit)
  })

  handle('publish:history', (db, filters) => queryPublishLog(db, filters))

  handle('publish:payload', (db, timetableId, kind, scheduleKey) =>
    getSchedulePayloadPreview(db, timetableId, kind, scheduleKey)
  )

  // ---------------- Publish hardening (verify, diff, history) ----------------
  handle('publish:verify', (db, timetableId, environment) =>
    withActivePublishStore(db, environment, (store, env) =>
      verifyWithServer(db, store, timetableId, env)
    )
  )

  handle('publish:verify-fix', (db, timetableId, payload) => {
    const opts = optionsObject(payload)
    return withActivePublishStore(db, opts.environment, (store, env) =>
      applyServerFix(db, store, { ...opts, timetableId, environment: env })
    )
  })

  handle('publish:diff', (db, timetableId, kind, scheduleKey, environment) =>
    withActivePublishStore(db, environment, (store, env) =>
      getScheduleDiff(db, store, timetableId, kind, scheduleKey, env)
    )
  )

  handle('publish:remote-keys', (db, kind, environment) => {
    const normalizedKind = String(kind ?? '').trim().toLowerCase()
    if (normalizedKind !== 'section' && normalizedKind !== 'teacher') {
      fail('Publish kind must be "section" or "teacher".')
    }
    return withActivePublishStore(db, environment, (store) => store.listKeys(normalizedKind))
  })

  // ---------------- Allocations ----------------
  handle('allocations:list', (db, sectionId) => {
    const id = requireId(sectionId, 'Section')
    const rows = db
      .prepare(
        `SELECT a.id, a.section_id, a.subject_id, sub.code AS subject_code, sub.name AS subject_name
         FROM allocations a
         JOIN subjects sub ON sub.id = a.subject_id
         WHERE a.section_id = ?
         ORDER BY sub.code`
      )
      .all(id)

    const teacherStmt = db.prepare(
      `SELECT t.id, t.code
       FROM allocation_teachers at
       JOIN teachers t ON t.id = at.teacher_id
       WHERE at.allocation_id = ?
       ORDER BY t.code`
    )

    return rows.map((row) => {
      const teachers = teacherStmt.all(row.id)
      return {
        ...row,
        teacher_ids: teachers.map((t) => t.id),
        teacher_codes: teachers.map((t) => t.code)
      }
    })
  })

  handle('allocations:save', (db, sectionId, subjectId, teacherIds) => {
    const section = requireId(sectionId, 'Section')
    const subject = requireId(subjectId, 'Subject')
    const teachers = normalizeTeacherIds(teacherIds)

    if (!db.prepare('SELECT id FROM sections WHERE id = ?').get(section)) fail('That section no longer exists.')
    if (!db.prepare('SELECT id FROM subjects WHERE id = ?').get(subject)) fail('That subject no longer exists.')
    for (const teacherId of teachers) {
      if (!db.prepare('SELECT id FROM teachers WHERE id = ?').get(teacherId)) {
        fail('One of the selected teachers no longer exists.')
      }
    }

    const id = db.transaction(() => {
      const existing = db
        .prepare('SELECT id FROM allocations WHERE section_id = ? AND subject_id = ?')
        .get(section, subject)
      let allocationId
      if (existing) {
        allocationId = existing.id
      } else {
        allocationId = Number(
          db
            .prepare('INSERT INTO allocations (section_id, subject_id) VALUES (?, ?)')
            .run(section, subject).lastInsertRowid
        )
      }

      db.prepare('DELETE FROM allocation_teachers WHERE allocation_id = ?').run(allocationId)
      const insert = db.prepare(
        'INSERT INTO allocation_teachers (allocation_id, teacher_id) VALUES (?, ?)'
      )
      for (const teacherId of teachers) insert.run(allocationId, teacherId)
      return allocationId
    })()

    return db.prepare('SELECT * FROM allocations WHERE id = ?').get(id)
  })

  handle('allocations:delete', (db, allocationId) => {
    const id = requireId(allocationId, 'Allocation')
    if (!db.prepare('SELECT id FROM allocations WHERE id = ?').get(id)) {
      fail('That allocation no longer exists.')
    }
    db.prepare('DELETE FROM allocations WHERE id = ?').run(id)
    return { id }
  })

  // ---------------- Slots (master timetable) ----------------
  // The handler bodies are in ./slotsApi.js (shared with the bug tests); the
  // registration below is the same code the renderer's IPC reaches.
  handle('slots:listBySection', slotsListBySection)
  handle('slots:save', slotsSave)
  handle('slots:check', slotsCheck)
  handle('slots:merge-candidates', slotsMergeCandidates)
  handle('slots:join-merge', slotsJoinMerge)
  handle('slots:leave-group', slotsLeaveGroup)
  handle('slots:busy', slotsBusy)
  handle('slots:delete', slotsDelete)

  // ---------------- Availability requests ----------------
  handle('availability:get', availabilityGet)
  handle('availability:save', availabilitySave)
  handle('availability:matrix', availabilityMatrix)
  handle('availability:summary', availabilitySummary)
  handle('availability:copy', availabilityCopy)

  // ---------------- Backup and restore ----------------
  handle('backup:info', () => backupInfo())
  handle('backup:now', () => backupNow())
  handle('backup:pick-restore', () => pickRestoreFile())
  handle('backup:inspect', (_db, path) => inspectRestore(path))
  handle('backup:restore', (_db, path) => restoreBackup(path))
  handle('backup:open-folder', () => openBackupsFolder())

  // The close guard is a one-way flag; the window's close handler reads it.
  ipcMain.on('app:editor-dirty', (_event, dirty) => setEditorDirty(dirty))
  ipcMain.handle('logs:renderer', (_event, payload = {}) => {
    logError('renderer', payload.message || 'Renderer error', payload)
    return { ok: true, data: true }
  })

  handle('timetable:validate', (db, timetableId) => {
    const id = requireId(timetableId, 'Timetable')
    if (!db.prepare('SELECT id FROM timetables WHERE id = ?').get(id)) {
      fail('That timetable no longer exists.')
    }
    return timetableCore.validateTimetable(db, id)
  })

  // ---------------- Generated views ----------------
  handle('views:faculty', (db, timetableId, teacherId) => {
    return timetableCore.facultyTimetable(
      db,
      requireId(timetableId, 'Timetable'),
      requireId(teacherId, 'Teacher')
    )
  })

  handle('views:venue', (db, timetableId, venueId) => {
    return timetableCore.venueTimetable(
      db,
      requireId(timetableId, 'Timetable'),
      requireId(venueId, 'Venue')
    )
  })

  handle('views:free', (db, timetableId, kind, id) => {
    const timetable = requireId(timetableId, 'Timetable')
    const target = requireId(id, 'Id')
    const normalizedKind = String(kind ?? '').trim().toLowerCase()

    let busyRows
    if (normalizedKind === 'teacher' || normalizedKind === 'faculty') {
      busyRows = timetableCore.facultyTimetable(db, timetable, target)
    } else if (normalizedKind === 'venue') {
      busyRows = timetableCore.venueTimetable(db, timetable, target)
    } else {
      fail('Free-period lookup must be for a "teacher" or a "venue".')
    }
    const periodCount = Number(
      db.prepare('SELECT period_count FROM timetables WHERE id = ?').get(timetable)?.period_count ?? 8
    )
    return timetableCore.freePeriods(busyRows, periodCount)
  })

  handle('views:summary', (db, timetableId) => {
    const timetable = requireId(timetableId, 'Timetable')
    if (!db.prepare('SELECT id FROM timetables WHERE id = ?').get(timetable)) {
      fail('That timetable no longer exists.')
    }
    return timetableCore.viewsSummary(db, timetable)
  })

  // ---------------- Excel / PDF export ----------------
  const EXPORT_KINDS = ['section', 'faculty', 'venue']
  const requireExportKind = (kind) => {
    const normalized = String(kind ?? '').trim().toLowerCase()
    if (!EXPORT_KINDS.includes(normalized)) fail('Export kind must be "section", "faculty" or "venue".')
    return normalized
  }
  const EXPORT_FORMATS = ['excel', 'pdf', 'both']
  const requireExportFormat = (format) => {
    const normalized = String(format ?? 'excel').trim().toLowerCase()
    if (!EXPORT_FORMATS.includes(normalized)) {
      fail('Format must be "excel", "pdf" or "both".')
    }
    return normalized
  }
  const PDF_SINGLES = {
    section: exportSectionPdf,
    faculty: exportFacultyPdf,
    venue: exportVenuePdf
  }

  handle('export:choose-folder', () => chooseFolder())

  handle('export:single', (db, kind, timetableId, id, format) => {
    const exportKind = requireExportKind(kind)
    const exportFormat = requireExportFormat(format)
    const timetable = requireId(timetableId, 'Timetable')
    const entryId = requireId(id, 'Id')
    if (exportFormat === 'pdf') return PDF_SINGLES[exportKind](db, timetable, entryId)
    return exportSingle(db, exportKind, timetable, entryId, exportFormat)
  })

  handle('export:one', (db, timetableId, kind, id, dir, format) => {
    const timetable = requireId(timetableId, 'Timetable')
    if (!db.prepare('SELECT id FROM timetables WHERE id = ?').get(timetable)) {
      fail('That timetable no longer exists.')
    }
    if (!String(dir ?? '').trim()) fail('Choose an export folder first.')
    return exportOne(
      db,
      requireExportKind(kind),
      timetable,
      requireId(id, 'Id'),
      String(dir),
      requireExportFormat(format)
    )
  })

  handle('export:combined', (db, timetableId, kind, dir, format) => {
    const timetable = requireId(timetableId, 'Timetable')
    if (!db.prepare('SELECT id FROM timetables WHERE id = ?').get(timetable)) {
      fail('That timetable no longer exists.')
    }
    if (!String(dir ?? '').trim()) fail('Choose an export folder first.')
    return exportCombined(
      db,
      timetable,
      requireExportKind(kind),
      String(dir),
      requireExportFormat(format)
    )
  })

  // Used by the Export page to preview a single sheet's file name.
  handle('export:preview', (db, kind, timetableId, id) => {
    return modelFor(db, requireExportKind(kind), timetableId, requireId(id, 'Id')).labels
  })

  handle('export:open-folder', (_db, folder) => openFolder(folder))
}
