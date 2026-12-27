// publishValidation.js — pure publish-readiness validator (no UI, no DB).
// Takes one snapshot built by the main process and returns a list of
// { level: 'error'|'warning', code, message, ref }.
// Unit-tested in tests/publish-validation.test.js.
//
// Snapshot shape:
//   {
//     timetable: { id, title, academic_year, start_time, period_minutes,
//                  lunch_minutes, period_count },
//     settings: { college_code, college_name },
//     sections: [{ id, timetable_id, semester, name, course, branch }],
//     slots: [{ id, section_id, day, start_period, span, kind, subject_id,
//               batch_no, elective_group, venue_id, label, merge_group,
//               constraint_override, teacher_ids }],
//     teachers: [{ id, code, name }],
//     subjects: [{ id, code, name }],
//     venues: [{ id, code, name, kind }],
//     otherTimetables: [{ id, title, academic_year, sections: [...] }]
//   }
//
// Double-booking rules follow timetable-core.checkConflicts: slots in the same
// merge_group are one real class, and elective_group rows of a section are
// parallel electives. Sections stay UNIQUE(timetable_id, semester, name);
// duplicate schedule keys across timetables are reported here.

import { getIdentityStatus, hasForbiddenCharacter, normalizeCode } from './publishIdentity.js'
import { getSlotTimes, isCrossingLunch } from '../src/shared/timing.js'

const ACTIVE_KINDS = ['L', 'T', 'P']
const DAY_NAMES = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function isActivity(slot) {
  return String(slot?.kind ?? '').toUpperCase() === 'ACTIVITY'
}

function overlaps(a, b) {
  if (Number(a.day) !== Number(b.day)) return false
  const aStart = Number(a.start_period)
  const bStart = Number(b.start_period)
  const aEnd = aStart + Number(a.span ?? 1)
  const bEnd = bStart + Number(b.span ?? 1)
  return aStart < bEnd && bStart < aEnd
}

function sectionLabel(section) {
  return section ? `Sem ${section.semester}-${section.name}` : 'Section'
}

function slotRef(slot, sectionsById) {
  return {
    type: 'slot',
    id: slot.id ?? null,
    section_id: slot.section_id ?? null,
    section: sectionLabel(sectionsById.get(slot.section_id))
  }
}

function checkCodes({ teachers, subjects, venues }, issues) {
  const groups = [
    ['teacher', teachers],
    ['subject', subjects],
    ['venue', venues]
  ]
  for (const [kind, rows] of groups) {
    const normalizedGroups = new Map()
    for (const row of rows ?? []) {
      const raw = String(row?.code ?? '')
      const code = raw.trim()
      if (!code) {
        issues.push({
          level: 'error',
          code: 'invalid-code',
          message: `${kind} #${row?.id ?? '?'} has an empty code.`,
          ref: { type: kind, id: row?.id ?? null }
        })
        continue
      }
      if (hasForbiddenCharacter(code)) {
        issues.push({
          level: 'error',
          code: 'invalid-code',
          message: `${kind} code "${code}" contains the "|" character.`,
          ref: { type: kind, id: row?.id ?? null }
        })
        continue
      }
      if (kind !== 'teacher') continue
      const normalized = normalizeCode(code)
      if (!normalizedGroups.has(normalized)) normalizedGroups.set(normalized, [])
      normalizedGroups.get(normalized).push({ id: row?.id ?? null, code })
    }
    if (kind !== 'teacher') continue
    for (const [normalized, entries] of normalizedGroups) {
      if (entries.length < 2) continue
      const codes = entries.map((entry) => `"${entry.code}"`).join(' and ')
      issues.push({
        level: 'error',
        code: 'teacher-code-collision',
        message: `Teacher codes ${codes} become identical after normalization ("${normalized}").`,
        ref: { type: 'teacher', id: entries[0].id, teacher_ids: entries.map((entry) => entry.id) }
      })
    }
  }
}

function checkDuplicateScheduleKeys(snapshot, issues) {
  const { timetable = {}, sections = [], settings = {}, otherTimetables = [] } = snapshot
  const timetableList = [
    {
      id: timetable?.id ?? null,
      title: timetable?.title ?? 'This timetable',
      academic_year: timetable?.academic_year,
      sections
    },
    ...otherTimetables.map((entry) => ({
      id: entry?.id ?? null,
      title: entry?.title ?? 'Another timetable',
      academic_year: entry?.academic_year,
      sections: entry?.sections ?? []
    }))
  ]

  const groups = new Map()
  for (const entry of timetableList) {
    for (const section of entry.sections) {
      const collegeCode = normalizeCode(settings?.college_code)
      const course = normalizeCode(section.course)
      const branch = normalizeCode(section.branch)
      const academicYear = String(entry.academic_year ?? '').trim()
      const semester = Number(section.semester)
      const name = normalizeCode(section.name)
      const complete =
        collegeCode && course && branch && academicYear && name && Number.isInteger(semester)
      if (!complete) continue
      if ([collegeCode, course, branch, academicYear, name].some(hasForbiddenCharacter)) continue
      const key = [collegeCode, course, branch, String(semester), name, academicYear].join('|')
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push({
        timetable_id: entry.id,
        timetable_title: entry.title,
        section_id: section.id ?? null,
        label: sectionLabel(section)
      })
    }
  }

  for (const [key, entries] of groups) {
    if (entries.length < 2) continue
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]
      if (entry.timetable_id !== (timetable?.id ?? null) && timetable?.id !== undefined) continue
      const others = entries.filter((_, otherIndex) => otherIndex !== index)
      const where = others
        .map((other) => `${other.label} in "${other.timetable_title}"`)
        .join(', ')
      issues.push({
        level: 'error',
        code: 'duplicate-schedule-key',
        message: `${entry.label} would generate schedule key ${key}, which is also generated by ${where}.`,
        ref: {
          type: 'section',
          id: entry.section_id,
          section_id: entry.section_id,
          section: entry.label,
          schedule_key: key,
          timetable_ids: [entry.timetable_id, ...others.map((other) => other.timetable_id)]
        }
      })
    }
  }
}

function checkDoubleBooking(slots, sectionsById, issues) {
  for (let i = 0; i < slots.length; i += 1) {
    const a = slots[i]
    for (let j = i + 1; j < slots.length; j += 1) {
      const b = slots[j]
      if (!overlaps(a, b)) continue
      // Members of one merged lecture are the same real-world class.
      if (a.merge_group && a.merge_group === b.merge_group) continue

      const where = `${DAY_NAMES[Number(a.day)] ?? 'Day'} P${Math.min(
        Number(a.start_period),
        Number(b.start_period)
      )}`

      const teachersA = new Set((a.teacher_ids ?? []).map(Number))
      for (const teacherId of (b.teacher_ids ?? []).map(Number)) {
        if (!teachersA.has(teacherId)) continue
        issues.push({
          level: 'error',
          code: 'teacher-double-booked',
          message: `Teacher #${teacherId} is booked twice on ${where}: ${slotRef(a, sectionsById).section} and ${slotRef(b, sectionsById).section}.`,
          ref: { ...slotRef(a, sectionsById), other_slot_id: b.id ?? null, teacher_id: teacherId }
        })
      }

      if (a.venue_id && Number(a.venue_id) === Number(b.venue_id)) {
        issues.push({
          level: 'error',
          code: 'venue-double-booked',
          message: `Venue #${a.venue_id} is booked twice on ${where}.`,
          ref: { ...slotRef(a, sectionsById), other_slot_id: b.id ?? null, venue_id: a.venue_id }
        })
      }

      if (Number(a.section_id) !== Number(b.section_id)) continue
      const aActivity = isActivity(a)
      const bActivity = isActivity(b)
      if (aActivity && bActivity) {
        issues.push({
          level: 'error',
          code: 'section-double-booked',
          message: `${slotRef(a, sectionsById).section} has two activities on ${where}.`,
          ref: { ...slotRef(a, sectionsById), other_slot_id: b.id ?? null }
        })
        continue
      }
      if (aActivity || bActivity) continue
      const batchesOverlap =
        !a.batch_no || !b.batch_no || Number(a.batch_no) === Number(b.batch_no)
      const sameElectiveGroup =
        Boolean(a.elective_group) && a.elective_group === b.elective_group
      if (batchesOverlap && !sameElectiveGroup) {
        issues.push({
          level: 'error',
          code: 'section-double-booked',
          message: `${slotRef(a, sectionsById).section} has two classes on ${where}.`,
          ref: { ...slotRef(a, sectionsById), other_slot_id: b.id ?? null }
        })
      }
    }
  }
}

/**
 * Returns a list of { level, code, message, ref }. No UI, no database.
 */
export function validatePublishReadiness(snapshot = {}) {
  const {
    timetable = {},
    settings = {},
    sections = [],
    slots = [],
    teachers = [],
    subjects = [],
    venues = []
  } = snapshot ?? {}
  const issues = []
  const sectionsById = new Map((sections ?? []).map((section) => [section.id, section]))
  const sectionIds = new Set(sectionsById.keys())
  const subjectIds = new Set((subjects ?? []).map((subject) => subject.id))
  const teacherIds = new Set((teachers ?? []).map((teacher) => teacher.id))
  const venueIds = new Set((venues ?? []).map((venue) => venue.id))
  const periodCount = Number(timetable?.period_count ?? 8)

  // 1. Missing or invalid identity.
  for (const entry of getIdentityStatus({ timetable, sections, settings })) {
    issues.push({
      level: 'error',
      code: entry.reason === 'invalid' ? 'invalid-identity' : 'missing-identity',
      message: entry.message,
      ref: {
        type: entry.scope === 'section' ? 'section' : entry.scope,
        id: entry.section_id ?? null,
        section_id: entry.section_id ?? null,
        field: entry.field
      }
    })
  }

  // 2. Code problems (empty, "|", teacher codes that normalize to the same value).
  checkCodes({ teachers, subjects, venues }, issues)

  // 3. Duplicate schedule keys across timetables.
  checkDuplicateScheduleKeys(snapshot, issues)

  // 4. Per-slot checks.
  const slotsBySection = new Map()
  for (const slot of slots ?? []) {
    if (!slotsBySection.has(slot.section_id)) slotsBySection.set(slot.section_id, [])
    slotsBySection.get(slot.section_id).push(slot)

    const ref = slotRef(slot, sectionsById)
    const kind = String(slot.kind ?? '').toUpperCase()
    const start = Number(slot.start_period)
    const span = Number(slot.span ?? 1)
    const end = start + span - 1
    const where = `${DAY_NAMES[Number(slot.day)] ?? 'Day'} P${start}${span > 1 ? `–P${end}` : ''}`

    if (end > periodCount || start < 1) {
      issues.push({
        level: 'error',
        code: 'slot-beyond-periods',
        message: `Slot on ${where} goes past the last period (P${periodCount}).`,
        ref
      })
    } else if (!getSlotTimes(timetable, start, span)) {
      issues.push({
        level: 'error',
        code: 'slot-beyond-periods',
        message: `Slot on ${where} has no clock time in this timetable.`,
        ref
      })
    }

    if (isCrossingLunch(start, span)) {
      issues.push({
        level: 'warning',
        code: 'slot-crosses-lunch',
        message: `Slot on ${where} crosses the lunch break.`,
        ref
      })
    }

    if (Number(slot.constraint_override) === 1) {
      issues.push({
        level: 'warning',
        code: 'constraint-override',
        message: `Slot on ${where} was saved with a constraint override.`,
        ref
      })
    }

    if (ACTIVE_KINDS.includes(kind)) {
      if (!slot.venue_id || !venueIds.has(slot.venue_id)) {
        issues.push({
          level: 'error',
          code: 'missing-venue',
          message: `Slot on ${where} has no venue.`,
          ref
        })
      }
      if (!slot.subject_id || !subjectIds.has(slot.subject_id)) {
        issues.push({
          level: 'error',
          code: 'missing-subject',
          message: `Slot on ${where} has no subject.`,
          ref
        })
      }
      const assigned = (slot.teacher_ids ?? []).map(Number)
      const unknown = assigned.filter((id) => !teacherIds.has(id))
      if (!assigned.length || unknown.length) {
        issues.push({
          level: 'error',
          code: 'missing-teacher',
          message: assigned.length
            ? `Slot on ${where} refers to a missing teacher.`
            : `Slot on ${where} has no teacher.`,
          ref: { ...ref, teacher_ids: unknown }
        })
      }
    }
  }

  // 5. Double-booking.
  checkDoubleBooking(slots ?? [], sectionsById, issues)

  // 6. Sections with no slots (warning).
  for (const section of sections ?? []) {
    if (!slotsBySection.has(section.id) || !slotsBySection.get(section.id).length) {
      issues.push({
        level: 'warning',
        code: 'empty-section',
        message: `${sectionLabel(section)} has no slots.`,
        ref: { type: 'section', id: section.id ?? null, section_id: section.id ?? null }
      })
    }
  }

  // Mention sections referenced by slots but not present in the snapshot.
  for (const sectionId of slotsBySection.keys()) {
    if (!sectionIds.has(sectionId)) {
      issues.push({
        level: 'error',
        code: 'missing-section',
        message: `A slot refers to section #${sectionId}, which is not in this timetable.`,
        ref: { type: 'section', id: sectionId, section_id: sectionId }
      })
    }
  }

  return issues
}
