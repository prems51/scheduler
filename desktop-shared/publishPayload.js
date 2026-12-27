// publishPayload.js — pure builders for the Scheduler ⇄ ClassMint data contract v1.
// No Electron, no database, no crypto here: only deterministic content documents.
// The main process adds isPublished / revision / publishedAt / contentHash
// (see src/main/publishHash.js and src/main/publishPayloads.js).
//
// Snapshot shape: the same one desktop-shared/publishValidation.js uses
//   {
//     timetable: { id, title, effective_from, academic_year, start_time,
//                  period_minutes, lunch_minutes, period_count },
//     settings: { college_code, college_name },
//     sections: [{ id, timetable_id, semester, name, course, branch,
//                  class_oc?, counselors? }],
//     slots: [{ id, section_id, day, start_period, span, kind, subject_id,
//               batch_no, elective_group, venue_id, label, merge_group,
//               constraint_override, teacher_ids }],
//     teachers: [{ id, code, name }],
//     subjects: [{ id, code, name }],
//     venues: [{ id, code, name, kind }]
//   }
//
// Ordering is stable everywhere (CONTRACT.md, sections 4.4 and 7):
//   lectures: startTime, typeOf, subject, batch, venue (+ tie-breakers)
//   subjects / teachers / mergedWith / classes / teacher codes: sorted.

import { buildSectionKey, buildTeacherKey, normalizeCode } from './publishIdentity.js'
import { getSlotTimes } from '../src/shared/timing.js'

export const SCHEMA_VERSION = 1
export const DAY_KEYS = Object.freeze([
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday'
])

function text(value) {
  return value === null || value === undefined ? '' : String(value)
}

function optionalText(value) {
  const result = text(value).trim()
  return result === '' ? null : result
}

function compareText(left, right) {
  const a = text(left)
  const b = text(right)
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

function idKey(value) {
  return String(value)
}

function requireRow(map, id, label) {
  const row = map.get(idKey(id))
  if (!row) throw new RangeError(`${label} #${text(id)} is not in this snapshot.`)
  return row
}

function makeContext(snapshot) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {}
  const timetable = source.timetable && typeof source.timetable === 'object' ? source.timetable : {}
  const settings = source.settings && typeof source.settings === 'object' ? source.settings : {}
  const sections = Array.isArray(source.sections) ? source.sections : []
  const slots = Array.isArray(source.slots) ? source.slots : []
  const teachers = Array.isArray(source.teachers) ? source.teachers : []
  const subjects = Array.isArray(source.subjects) ? source.subjects : []
  const venues = Array.isArray(source.venues) ? source.venues : []

  const sectionById = new Map(
    sections.map((section) => [
      idKey(section.id),
      {
        id: section.id,
        name: normalizeCode(section.name),
        course: normalizeCode(section.course),
        branch: normalizeCode(section.branch),
        semester: Number(section.semester),
        classOC: optionalText(section.class_oc),
        counselors: optionalText(section.counselors)
      }
    ])
  )

  const teacherById = new Map(
    teachers.map((teacher) => [
      idKey(teacher.id),
      {
        id: teacher.id,
        code: normalizeCode(teacher.code),
        name: text(teacher.name)
      }
    ])
  )

  const subjectById = new Map(
    subjects.map((subject) => [
      idKey(subject.id),
      {
        id: subject.id,
        code: normalizeCode(subject.code),
        name: text(subject.name)
      }
    ])
  )

  const venueById = new Map(
    venues.map((venue) => [
      idKey(venue.id),
      {
        id: venue.id,
        code: normalizeCode(venue.code)
      }
    ])
  )

  const mergeGroupSections = new Map()
  for (const slot of slots) {
    const group = optionalText(slot.merge_group)
    if (!group) continue
    if (!mergeGroupSections.has(group)) mergeGroupSections.set(group, new Set())
    mergeGroupSections.get(group).add(idKey(slot.section_id))
  }

  return {
    timetable,
    settings,
    slots,
    sectionById,
    teacherById,
    subjectById,
    venueById,
    mergeGroupSections
  }
}

function academicYearOf(timetable) {
  return text(timetable?.academic_year ?? timetable?.academicYear).trim()
}

function collegeOf(settings) {
  return {
    code: normalizeCode(settings?.college_code),
    name: text(settings?.college_name).trim()
  }
}

function typeOfSlot(slot) {
  const raw = String(slot?.kind ?? '').trim().toUpperCase()
  if (raw === 'ACTIVITY' || raw === 'A') return 'A'
  if (raw === 'L' || raw === 'T' || raw === 'P') return raw
  throw new RangeError(`Slot #${text(slot?.id)} has an unknown kind "${text(slot?.kind)}".`)
}

function dayKeyOf(slot) {
  const day = Number(slot?.day)
  if (!Number.isInteger(day) || day < 1 || day > DAY_KEYS.length) {
    throw new RangeError(`Slot #${text(slot?.id)} has an invalid day "${text(slot?.day)}".`)
  }
  return DAY_KEYS[day - 1]
}

function timesOf(timetable, slot) {
  const times = getSlotTimes(timetable, slot?.start_period, slot?.span ?? 1)
  if (!times) {
    throw new RangeError(
      `Slot #${text(slot?.id)} on ${dayKeyOf(slot)} P${text(slot?.start_period)} has no clock time in this timetable.`
    )
  }
  return times
}

function batchLabel(sectionInfo, slot) {
  const raw = slot?.batch_no
  if (raw === null || raw === undefined || raw === '') return null
  const batchNo = Number(raw)
  if (batchNo !== 1 && batchNo !== 2) {
    throw new RangeError(`Slot #${text(slot?.id)} has an invalid batch number "${text(raw)}".`)
  }
  return `${sectionInfo.name}${batchNo}`
}

function normalizeTeacherCodes(ctx, slot) {
  const codes = new Set()
  for (const teacherId of slot?.teacher_ids ?? []) {
    const teacher = requireRow(ctx.teacherById, teacherId, 'Teacher')
    codes.add(teacher.code)
  }
  return [...codes].sort(compareText)
}

function rememberTeacher(ctx, used, teacherId) {
  const teacher = requireRow(ctx.teacherById, teacherId, 'Teacher')
  const existing = used.get(teacher.code)
  if (!existing || Number(teacher.id) < Number(existing.id)) {
    used.set(teacher.code, { code: teacher.code, name: teacher.name, id: teacher.id })
  }
}

function rememberSubject(used, subject) {
  const existing = used.get(subject.code)
  if (!existing || Number(subject.id) < Number(existing.id)) {
    used.set(subject.code, { code: subject.code, name: subject.name, id: subject.id })
  }
}

function codeNameList(map) {
  return [...map.values()]
    .map((entry) => ({ code: entry.code, name: entry.name }))
    .sort((left, right) => compareText(left.code, right.code))
}

function compareSectionLectures(left, right) {
  return (
    compareText(left.startTime, right.startTime) ||
    compareText(left.typeOf, right.typeOf) ||
    compareText(left.subject, right.subject) ||
    compareText(left.batch ?? '', right.batch ?? '') ||
    compareText(left.venue ?? '', right.venue ?? '') ||
    compareText(left.endTime, right.endTime) ||
    compareText((left.teachers ?? []).join(','), (right.teachers ?? []).join(',')) ||
    compareText(left.electiveGroup ?? '', right.electiveGroup ?? '') ||
    compareText(left.mergeGroup ?? '', right.mergeGroup ?? '') ||
    compareText((left.mergedWith ?? []).join(','), (right.mergedWith ?? []).join(',')) ||
    compareText(left.subjectName ?? '', right.subjectName ?? '')
  )
}

function mergedWithOf(ctx, slot, sectionInfo) {
  const group = optionalText(slot.merge_group)
  if (!group) return []
  const peers = new Set()
  for (const sectionId of ctx.mergeGroupSections.get(group) ?? []) {
    if (sectionId === idKey(sectionInfo.id)) continue
    const peer = ctx.sectionById.get(sectionId)
    if (peer?.name) peers.add(peer.name)
  }
  return [...peers].sort(compareText)
}

function buildSectionLecture(ctx, slot, sectionInfo, usedSubjects, usedTeachers) {
  const typeOf = typeOfSlot(slot)
  const times = timesOf(ctx.timetable, slot)
  const lecture = {}

  if (typeOf === 'A') {
    const label = optionalText(slot.label)
    if (!label) {
      throw new RangeError(`Activity slot #${text(slot.id)} has no label.`)
    }
    lecture.subject = label
    lecture.typeOf = 'A'
    lecture.startTime = times.start
    lecture.endTime = times.end
    lecture.teachers = []
    if (slot.venue_id !== null && slot.venue_id !== undefined && slot.venue_id !== '') {
      const venue = requireRow(ctx.venueById, slot.venue_id, 'Venue')
      lecture.venue = venue.code
    }
    return lecture
  }

  if (!slot.subject_id) {
    throw new RangeError(`Slot #${text(slot.id)} has no subject.`)
  }
  const subject = requireRow(ctx.subjectById, slot.subject_id, 'Subject')
  const subjectName = subject.name
  const teacherIds = [...new Set((slot.teacher_ids ?? []).map(idKey))]
  const teacherCodes = normalizeTeacherCodes(ctx, slot)
  for (const teacherId of teacherIds) rememberTeacher(ctx, usedTeachers, teacherId)
  rememberSubject(usedSubjects, subject)

  lecture.subject = subject.code
  if (subjectName !== '') lecture.subjectName = subjectName
  lecture.typeOf = typeOf

  const batch = batchLabel(sectionInfo, slot)
  if (batch) lecture.batch = batch

  lecture.startTime = times.start
  lecture.endTime = times.end
  lecture.teachers = teacherCodes

  if (slot.venue_id !== null && slot.venue_id !== undefined && slot.venue_id !== '') {
    const venue = requireRow(ctx.venueById, slot.venue_id, 'Venue')
    lecture.venue = venue.code
  }

  const electiveGroup = optionalText(slot.elective_group)
  if (electiveGroup) lecture.electiveGroup = electiveGroup

  const mergeGroup = optionalText(slot.merge_group)
  if (mergeGroup) {
    lecture.mergeGroup = mergeGroup
    const mergedWith = mergedWithOf(ctx, slot, sectionInfo)
    if (mergedWith.length) lecture.mergedWith = mergedWith
  }

  return lecture
}

/**
 * Content document for one section (CONTRACT.md, section 5), without the
 * lifecycle fields isPublished / revision / publishedAt / contentHash.
 */
export function buildSectionDoc(snapshot, sectionId) {
  const ctx = makeContext(snapshot)
  const sectionInfo = requireRow(ctx.sectionById, sectionId, 'Section')
  const academicYear = academicYearOf(ctx.timetable)
  const college = collegeOf(ctx.settings)

  const scheduleKey = buildSectionKey({
    collegeCode: ctx.settings?.college_code,
    course: sectionInfo.course,
    branch: sectionInfo.branch,
    semester: sectionInfo.semester,
    section: sectionInfo.name,
    academicYear
  })

  const usedSubjects = new Map()
  const usedTeachers = new Map()
  const days = new Map(DAY_KEYS.map((day) => [day, []]))

  for (const slot of ctx.slots) {
    if (idKey(slot.section_id) !== idKey(sectionInfo.id)) continue
    const day = dayKeyOf(slot)
    days.get(day).push(buildSectionLecture(ctx, slot, sectionInfo, usedSubjects, usedTeachers))
  }

  for (const day of DAY_KEYS) {
    days.get(day).sort(compareSectionLectures)
  }

  const document = {
    schemaVersion: SCHEMA_VERSION,
    scheduleKey,
    college: college.code,
    collegeName: college.name,
    course: sectionInfo.course,
    branch: sectionInfo.branch,
    semester: sectionInfo.semester,
    section: sectionInfo.name,
    academicYear,
    title: text(ctx.timetable?.title).trim()
  }

  const effectiveFrom = optionalText(ctx.timetable?.effective_from)
  if (effectiveFrom) document.effectiveFrom = effectiveFrom
  if (sectionInfo.classOC) document.classOC = sectionInfo.classOC
  if (sectionInfo.counselors) document.counselors = sectionInfo.counselors

  document.subjects = codeNameList(usedSubjects)
  document.teachers = codeNameList(usedTeachers)
  for (const day of DAY_KEYS) document[day] = days.get(day)

  return document
}

function classRefOf(sectionInfo, slot) {
  const ref = {
    course: sectionInfo.course,
    branch: sectionInfo.branch,
    semester: sectionInfo.semester,
    section: sectionInfo.name
  }
  const batch = batchLabel(sectionInfo, slot)
  if (batch) ref.batch = batch
  return ref
}

function compareTeacherLectures(left, right) {
  return (
    compareText(left.startTime, right.startTime) ||
    compareText(left.typeOf, right.typeOf) ||
    compareText(left.subject, right.subject) ||
    compareText(left.venue ?? '', right.venue ?? '') ||
    compareText(left.endTime, right.endTime) ||
    compareText(left.electiveGroup ?? '', right.electiveGroup ?? '') ||
    compareText(left.subjectName ?? '', right.subjectName ?? '') ||
    compareText(JSON.stringify(left.classes), JSON.stringify(right.classes))
  )
}

function compareClassRefs(left, right) {
  return (
    compareText(left.course, right.course) ||
    compareText(left.branch, right.branch) ||
    Number(left.semester) - Number(right.semester) ||
    compareText(left.section, right.section) ||
    compareText(left.batch ?? '', right.batch ?? '')
  )
}

/**
 * Content document for one teacher (CONTRACT.md, section 7), without the
 * lifecycle fields isPublished / revision / publishedAt / contentHash.
 * Built from the draft timetable slots; does not depend on section publishing.
 * A merged lecture becomes ONE entry with one item in `classes` per section.
 */
export function buildTeacherDoc(snapshot, teacherId) {
  const ctx = makeContext(snapshot)
  const teacher = requireRow(ctx.teacherById, teacherId, 'Teacher')
  const academicYear = academicYearOf(ctx.timetable)
  const college = collegeOf(ctx.settings)

  const scheduleKey = buildTeacherKey({
    collegeCode: ctx.settings?.college_code,
    teacherCode: teacher.code,
    academicYear,
    semesterType: ctx.timetable?.semester_type ?? ctx.timetable?.semesterType
  })

  const groupsByDay = new Map(DAY_KEYS.map((day) => [day, new Map()]))
  const wantedTeacherId = idKey(teacher.id)

  for (const slot of ctx.slots) {
    if (typeOfSlot(slot) === 'A') continue
    const assigned = (slot.teacher_ids ?? []).map(idKey)
    if (!assigned.includes(wantedTeacherId)) continue

    const sectionInfo = requireRow(ctx.sectionById, slot.section_id, 'Section')
    if (!slot.subject_id) {
      throw new RangeError(`Slot #${text(slot.id)} has no subject.`)
    }
    const subject = requireRow(ctx.subjectById, slot.subject_id, 'Subject')
    const times = timesOf(ctx.timetable, slot)
    const day = dayKeyOf(slot)
    const venueCode =
      slot.venue_id !== null && slot.venue_id !== undefined && slot.venue_id !== ''
        ? requireRow(ctx.venueById, slot.venue_id, 'Venue').code
        : null
    const electiveGroup = optionalText(slot.elective_group)
    const mergeGroup = optionalText(slot.merge_group)
    const typeOf = typeOfSlot(slot)

    const groupKey = JSON.stringify([
      times.start,
      times.end,
      typeOf,
      subject.code,
      venueCode,
      electiveGroup,
      mergeGroup
    ])
    const dayGroups = groupsByDay.get(day)
    let group = dayGroups.get(groupKey)
    if (!group) {
      group = {
        subject: subject.code,
        subjectName: subject.name,
        typeOf,
        startTime: times.start,
        endTime: times.end,
        venue: venueCode,
        electiveGroup,
        classes: new Map()
      }
      dayGroups.set(groupKey, group)
    }

    const classRef = classRefOf(sectionInfo, slot)
    const classKey = JSON.stringify([
      classRef.course,
      classRef.branch,
      classRef.semester,
      classRef.section,
      classRef.batch ?? null
    ])
    if (!group.classes.has(classKey)) group.classes.set(classKey, classRef)
  }

  const document = {
    schemaVersion: SCHEMA_VERSION,
    scheduleKey,
    college: college.code,
    collegeName: college.name,
    teacherCode: teacher.code,
    teacherName: teacher.name.trim(),
    academicYear
  }

  for (const day of DAY_KEYS) {
    const lectures = [...groupsByDay.get(day).values()]
      .map((group) => {
        const lecture = {
          subject: group.subject
        }
        if (group.subjectName !== '') lecture.subjectName = group.subjectName
        lecture.typeOf = group.typeOf
        lecture.startTime = group.startTime
        lecture.endTime = group.endTime
        if (group.venue) lecture.venue = group.venue
        if (group.electiveGroup) lecture.electiveGroup = group.electiveGroup
        lecture.classes = [...group.classes.values()].sort(compareClassRefs)
        return lecture
      })
      .sort(compareTeacherLectures)
    document[day] = lectures
  }

  return document
}
