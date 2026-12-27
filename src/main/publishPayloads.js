// publishPayloads.js — main-process wrappers that turn the pure content
// documents into complete contract payloads (with lifecycle fields + hash).
// Used by the dev export script now and by the Publish flow in later phases.

import { buildSectionDoc, buildTeacherDoc } from '../../desktop-shared/publishPayload.js'
import { withPublishMetadata } from './publishHash.js'

function compareScheduleKeys(left, right) {
  const a = String(left?.scheduleKey ?? '')
  const b = String(right?.scheduleKey ?? '')
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

export function buildSectionPayload(snapshot, sectionId, metadata = {}) {
  return withPublishMetadata(buildSectionDoc(snapshot, sectionId), metadata)
}

export function buildTeacherPayload(snapshot, teacherId, metadata = {}) {
  return withPublishMetadata(buildTeacherDoc(snapshot, teacherId), metadata)
}

/** Teacher ids that have at least one non-activity slot in this timetable. */
export function teacherIdsUsedInSnapshot(snapshot) {
  const ids = new Set()
  for (const slot of snapshot?.slots ?? []) {
    const kind = String(slot?.kind ?? '').trim().toUpperCase()
    if (kind === 'ACTIVITY' || kind === 'A') continue
    for (const teacherId of slot?.teacher_ids ?? []) ids.add(String(teacherId))
  }
  return ids
}

/**
 * Builds every section payload and every used teacher payload for one
 * timetable snapshot. Returns arrays sorted by scheduleKey.
 */
export function buildTimetablePayloads(snapshot, metadata = {}) {
  const sections = (snapshot?.sections ?? [])
    .map((section) => ({
      section_id: section.id,
      doc: buildSectionPayload(snapshot, section.id, metadata)
    }))
    .sort((left, right) => compareScheduleKeys(left.doc, right.doc))

  const usedTeacherIds = teacherIdsUsedInSnapshot(snapshot)
  const teachers = (snapshot?.teachers ?? [])
    .filter((teacher) => usedTeacherIds.has(String(teacher.id)))
    .map((teacher) => ({
      teacher_id: teacher.id,
      doc: buildTeacherPayload(snapshot, teacher.id, metadata)
    }))
    .sort((left, right) => compareScheduleKeys(left.doc, right.doc))

  return { sections, teachers }
}
