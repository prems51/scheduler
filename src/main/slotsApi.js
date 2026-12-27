// slotsApi.js — the logic behind the slots:* IPC channels, without Electron.
// ipc.js registers these functions one-to-one on ipcMain, so a test that calls
// them is driving the exact same code path the renderer's UI drives.
//
// Shared validators live in ./validators.js and are re-exported here for the
// existing importers.

import timetableCore from '../../timetable-core.js'
import {
  UserError,
  fail,
  requireText,
  requireId,
  optionalId,
  optionalText,
  normalizeTeacherIds,
  normalizeSubjectCode,
  normalizeSlot,
  validateSlotRefs
} from './validators.js'

export {
  UserError,
  fail,
  requireText,
  requireId,
  optionalId,
  optionalText,
  normalizeTeacherIds,
  normalizeSubjectCode,
  normalizeSlot,
  validateSlotRefs
}

// ---------- handlers (same bodies ipc.js registered) ----------

/** slots:listBySection */
export function slotsListBySection(db, sectionId) {
  return timetableCore.sectionSlots(db, requireId(sectionId, 'Section'))
}

/** slots:save — `problems` on success are warnings only (soft requests). */
export function slotsSave(db, slot = {}, teacherIds = [], slotId = null, options = {}) {
  const normalized = normalizeSlot(slot)
  // Activities never carry teachers, whatever the editor sent.
  const teachers = normalized.kind === 'ACTIVITY' ? [] : normalizeTeacherIds(teacherIds)
  validateSlotRefs(db, normalized, teachers)
  const result = timetableCore.saveSlot(
    db,
    normalized,
    teachers,
    slotId === null || slotId === undefined ? null : requireId(slotId, 'Slot'),
    { overrideConstraints: Boolean(options?.overrideConstraints) }
  )

  if (!result.ok) {
    fitProblems(result)
  }
  return {
    ...db.prepare('SELECT * FROM slots WHERE id = ?').get(result.id),
    problems: result.problems ?? []
  }
}

/** slots:check — clashes plus availability problems (with level/overridable). */
export function slotsCheck(db, slot = {}, teacherIds = [], slotId = null) {
  const normalized = normalizeSlot(slot)
  const teachers = normalized.kind === 'ACTIVITY' ? [] : normalizeTeacherIds(teacherIds)
  validateSlotRefs(db, normalized, teachers)
  const ignore =
    slotId === null || slotId === undefined ? null : requireId(slotId, 'Slot')
  const clashes = timetableCore.checkConflicts(db, normalized, teachers, ignore)
  const constraints = timetableCore.checkConstraints(db, normalized, teachers)
  return [...clashes, ...constraints]
}

/** slots:merge-candidates — the conflicts the editor offers as merges. */
export function slotsMergeCandidates(db, slot = {}, teacherIds = [], slotId = null) {
  const normalized = normalizeSlot(slot)
  const teachers = normalized.kind === 'ACTIVITY' ? [] : normalizeTeacherIds(teacherIds)
  validateSlotRefs(db, normalized, teachers)
  return timetableCore.findMergeCandidates(
    db,
    normalized,
    teachers,
    slotId === null || slotId === undefined ? null : requireId(slotId, 'Slot')
  )
}

/** slots:join-merge — adopts the other slot's teachers/venue; nothing written. */
export function slotsJoinMerge(db, slot = {}, candidateSlotId) {
  const normalized = normalizeSlot(slot)
  const result = timetableCore.joinMergeGroup(db, normalized, requireId(candidateSlotId, 'Slot'))
  if (!result.ok) {
    fail(result.problems[0]?.message || 'This slot cannot be merged.', {
      problems: result.problems
    })
  }
  return result
}

/** slots:leave-group — detach this section from the merged lecture in one save. */
export function slotsLeaveGroup(db, slotId, slot = null, teacherIds = null, options = {}) {
  const id = requireId(slotId, 'Slot')
  const row = db.prepare('SELECT * FROM slots WHERE id = ?').get(id)
  if (!row) fail('That slot no longer exists.')
  if (!row.merge_group) return { id, merge_group: null, problems: [] }

  const payload = slot ? normalizeSlot({ ...slot, merge_group: null }) : normalizeSlot(row)
  const teachers =
    teacherIds === null || teacherIds === undefined
      ? db
          .prepare('SELECT teacher_id FROM slot_teachers WHERE slot_id = ?')
          .all(id)
          .map((entry) => entry.teacher_id)
      : normalizeTeacherIds(teacherIds)
  validateSlotRefs(db, payload, payload.kind === 'ACTIVITY' ? [] : teachers)

  const result = timetableCore.saveSlot(
    db,
    { ...payload, detach: true, merge_group: null },
    payload.kind === 'ACTIVITY' ? [] : teachers,
    id,
    { overrideConstraints: Boolean(options?.overrideConstraints) }
  )
  if (!result.ok) {
    fail(result.problems[0]?.message || 'This section cannot leave the merged lecture yet.', {
      problems: result.problems
    })
  }
  return { id, merge_group: null }
}

/** slots:busy — teachers/venues occupied in the given window, group aware. */
export function slotsBusy(
  db,
  timetableId,
  day,
  startPeriod,
  span,
  ignoreSlotId = null,
  mergeGroupId = null
) {
  const timetable = requireId(timetableId, 'Timetable')
  if (!db.prepare('SELECT id FROM timetables WHERE id = ?').get(timetable)) {
    fail('That timetable no longer exists.')
  }

  const dayNumber = Number(day)
  if (!Number.isInteger(dayNumber) || dayNumber < 1 || dayNumber > 6) {
    fail('Day must be 1 (Mon) to 6 (Sat).')
  }
  const start = Number(startPeriod)
  if (!Number.isInteger(start) || start < 1 || start > 8) fail('Start period must be 1 to 8.')
  const length = Number(span ?? 1)
  if (!Number.isInteger(length) || length < 1 || length > 8) fail('Span must be 1 to 8 periods.')

  const ignore =
    ignoreSlotId === null || ignoreSlotId === undefined ? null : requireId(ignoreSlotId, 'Slot')
  const mergeGroup = optionalText(mergeGroupId)

  return {
    ...timetableCore.busyResources(db, timetable, dayNumber, start, length, ignore, mergeGroup),
    constraints: timetableCore.busyConstraintLevels(db, timetable, dayNumber, start, length)
  }
}

/** slots:delete — removes this section's slot only; the merged rest stays. */
export function slotsDelete(db, slotId) {
  const id = requireId(slotId, 'Slot')
  if (!db.prepare('SELECT id FROM slots WHERE id = ?').get(id)) fail('That slot no longer exists.')
  return timetableCore.deleteSlot(db, id)
}

function fitProblems(result) {
  const problems = result.problems || []
  const blocking = timetableCore.blockingProblems(problems)
  fail(blocking[0]?.message || 'This slot conflicts with another class.', { problems })
}
