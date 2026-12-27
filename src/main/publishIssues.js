import {
  buildSectionKey,
  buildTeacherKey,
  normalizeCode
} from '../../desktop-shared/publishIdentity.js'

/**
 * Build schedule-key indexes from the draft snapshot without building full
 * payload documents. Used to map validator issues to affected schedules.
 */
export function buildKeyIndex(snapshot) {
  const sectionKeyById = new Map()
  const teacherKeyById = new Map()
  const settings = snapshot?.settings ?? {}
  const timetable = snapshot?.timetable ?? {}
  const collegeCode = settings.college_code
  const academicYear = timetable.academic_year

  for (const section of snapshot?.sections ?? []) {
    try {
      const key = buildSectionKey({
        collegeCode,
        course: normalizeCode(section.course),
        branch: normalizeCode(section.branch),
        semester: Number(section.semester),
        section: normalizeCode(section.name),
        academicYear
      })
      if (key) sectionKeyById.set(String(section.id), key)
    } catch {
      // Identity may be incomplete; status/service reports that separately.
    }
  }
  for (const teacher of snapshot?.teachers ?? []) {
    try {
      const key = buildTeacherKey({
        collegeCode,
        teacherCode: normalizeCode(teacher.code),
        academicYear,
        semesterType: timetable.semester_type
      })
      if (key) teacherKeyById.set(String(teacher.id), key)
    } catch {
      // Identity may be incomplete.
    }
  }
  return { sectionKeyById, teacherKeyById }
}

/**
 * Map error-level validator issues to the schedule keys they block.
 * Returns a Map<scheduleKey, issue[]>.
 */
export function mapIssuesToScheduleKeys(snapshot, issues, keyIndex = buildKeyIndex(snapshot)) {
  const { sectionKeyById, teacherKeyById } = keyIndex
  const blockedByKey = new Map()
  const allKeys = new Set()
  for (const key of sectionKeyById.values()) allKeys.add(key)
  for (const key of teacherKeyById.values()) allKeys.add(key)

  const slotById = new Map(
    (snapshot?.slots ?? []).map((slot) => [String(slot.id), slot])
  )

  const add = (key, issue) => {
    if (!key) return false
    if (!blockedByKey.has(key)) blockedByKey.set(key, [])
    blockedByKey.get(key).push(issue)
    return true
  }

  for (const issue of issues ?? []) {
    const ref = issue.ref ?? {}
    const keys = new Set()
    const collectKey = (key) => {
      if (!key) return false
      keys.add(key)
      return true
    }
    const collectSlot = (slotId) => {
      if (slotId === null || slotId === undefined) return false
      const slot = slotById.get(String(slotId))
      if (!slot) return false
      let matched = false
      matched = collectKey(sectionKeyById.get(String(slot.section_id))) || matched
      for (const teacherId of slot.teacher_ids ?? []) {
        matched = collectKey(teacherKeyById.get(String(teacherId))) || matched
      }
      return matched
    }
    const collectSection = (sectionId) => {
      if (sectionId === null || sectionId === undefined) return false
      return collectKey(sectionKeyById.get(String(sectionId)))
    }
    const collectTeacher = (teacherId) => {
      if (teacherId === null || teacherId === undefined) return false
      return collectKey(teacherKeyById.get(String(teacherId)))
    }

    let matched = false
    switch (ref.type) {
      case 'slot': {
        matched = collectSlot(ref.id) || matched
        matched = collectSlot(ref.other_slot_id) || matched
        matched = collectSection(ref.section_id) || matched
        matched = collectTeacher(ref.teacher_id) || matched
        for (const teacherId of ref.teacher_ids ?? []) {
          matched = collectTeacher(teacherId) || matched
        }
        break
      }
      case 'section': {
        if (ref.schedule_key && allKeys.has(ref.schedule_key)) {
          matched = collectKey(ref.schedule_key) || matched
        }
        matched = collectSection(ref.section_id ?? ref.id) || matched
        break
      }
      case 'teacher': {
        matched = collectTeacher(ref.id) || matched
        matched = collectTeacher(ref.teacher_id) || matched
        for (const teacherId of ref.teacher_ids ?? []) {
          matched = collectTeacher(teacherId) || matched
        }
        break
      }
      default:
        break
    }
    if (!matched) {
      for (const key of allKeys) keys.add(key)
    }
    for (const key of keys) add(key, issue)
  }
  return blockedByKey
}
