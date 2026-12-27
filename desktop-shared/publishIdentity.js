// publishIdentity.js — pure identity helpers for the future Publish feature.
// No Electron, no React, no database here. The mobile app finds a timetable
// with these keys, so they are built in exactly one place. Unit-tested in
// tests/publish-identity.test.js.

export const FORBIDDEN_CHARACTER = '|'
export const SEMESTER_TYPES = Object.freeze(['ODD', 'EVEN'])

/** Trim, collapse inner whitespace, uppercase. */
export function normalizeCode(value) {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
}

export function hasForbiddenCharacter(value) {
  return String(value ?? '').includes(FORBIDDEN_CHARACTER)
}

/** Readable error for a value that cannot become a schedule key part, or null. */
export function identityFieldError(value, label = 'Value') {
  const text = String(value ?? '').trim()
  if (!text) return `${label} is required.`
  if (hasForbiddenCharacter(text)) return `${label} must not contain the "|" character.`
  return null
}

/** Checks "YYYY-YYYY" where the second year is the first year plus one. */
export function validateAcademicYear(value) {
  const text = String(value ?? '').trim()
  if (!text) return { ok: false, error: 'Academic year is required.' }
  const match = /^(\d{4})-(\d{4})$/.exec(text)
  if (!match) {
    return { ok: false, error: 'Academic year must look like 2026-2027.' }
  }
  const first = Number(match[1])
  const second = Number(match[2])
  if (second !== first + 1) {
    return {
      ok: false,
      error: `Academic year must be two consecutive years, like ${first}-${first + 1}.`
    }
  }
  return { ok: true, error: null }
}

/** Returns 'ODD' or 'EVEN' for a valid semester type, otherwise null. */
export function normalizeSemesterType(value) {
  const text = String(value ?? '').trim().toUpperCase()
  return SEMESTER_TYPES.includes(text) ? text : null
}

/** Human label for a semester type: "Odd Semester" / "Even Semester". */
export function semesterTypeLabel(value) {
  const type = normalizeSemesterType(value)
  if (type === 'ODD') return 'Odd Semester'
  if (type === 'EVEN') return 'Even Semester'
  return ''
}

/**
 * Builds the automatic timetable title from the academic year and semester
 * type: "Student Timetable 2026-2027 (Odd Semester)".
 */
export function buildTimetableTitle({ academicYear, semesterType } = {}) {
  const year = String(academicYear ?? '').trim()
  const label = semesterTypeLabel(semesterType)
  if (!year || !label) return ''
  return `Student Timetable ${year} (${label})`
}

/**
 * Suggests an academic year from an effective date. June or later starts that
 * year's session; earlier months belong to the session that started last year.
 * The value is only a suggestion; the user confirms it.
 */
export function suggestAcademicYear(effectiveFrom) {
  const match = /^(\d{4})-(\d{2})/.exec(String(effectiveFrom ?? '').trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  if (month < 1 || month > 12) return null
  const start = month >= 6 ? year : year - 1
  return `${start}-${start + 1}`
}

function keyPart(value, label, { normalize = true } = {}) {
  const text = String(value ?? '').trim()
  if (!text) throw new RangeError(`${label} is required for the schedule key.`)
  if (hasForbiddenCharacter(text)) {
    throw new RangeError(`${label} must not contain the "|" character.`)
  }
  return normalize ? normalizeCode(text) : text.replace(/\s+/g, ' ')
}

function yearPart(value) {
  const year = keyPart(value, 'Academic year', { normalize: false })
  const check = validateAcademicYear(year)
  if (!check.ok) throw new RangeError(check.error)
  return year
}

function semesterPart(value) {
  const number = Number(value)
  if (!Number.isInteger(number) || number < 1) {
    throw new RangeError('Semester must be a whole number from 1 to 8.')
  }
  return String(number)
}

function semesterTypePart(value) {
  const type = normalizeSemesterType(value)
  if (!type) throw new RangeError('Semester type must be Odd or Even.')
  return type
}

/** COLLEGE|COURSE|BRANCH|SEMESTER|SECTION|ACADEMICYEAR */
export function buildSectionKey({
  collegeCode,
  course,
  branch,
  semester,
  section,
  academicYear
} = {}) {
  return [
    keyPart(collegeCode, 'College code'),
    keyPart(course, 'Course'),
    keyPart(branch, 'Branch'),
    semesterPart(semester),
    keyPart(section, 'Section'),
    yearPart(academicYear)
  ].join(FORBIDDEN_CHARACTER)
}

/** COLLEGE|TEACHERCODE|ACADEMICYEAR|SEMESTERTYPE (ODD or EVEN) */
export function buildTeacherKey({ collegeCode, teacherCode, academicYear, semesterType } = {}) {
  return [
    keyPart(collegeCode, 'College code'),
    keyPart(teacherCode, 'Teacher code'),
    yearPart(academicYear),
    semesterTypePart(semesterType)
  ].join(FORBIDDEN_CHARACTER)
}

/**
 * Lists exactly what publish identity is missing. Returns an array of
 * { scope, field, reason, section_id, section, message }; empty means ready.
 * `input` is { timetable, sections = [], settings = {} }.
 */
export function getIdentityStatus({ timetable = {}, sections = [], settings = {} } = {}) {
  const missing = []
  const add = (scope, field, reason, message, section = null) => {
    missing.push({
      scope,
      field,
      reason,
      section_id: section?.id ?? null,
      section: section ? `Sem ${section.semester}-${section.name}` : null,
      message
    })
  }
  const checkField = (scope, field, value, label, section = null) => {
    const text = String(value ?? '').trim()
    if (!text) {
      add(scope, field, 'missing', `${label} is missing.`, section)
      return false
    }
    if (hasForbiddenCharacter(text)) {
      add(scope, field, 'invalid', `${label} must not contain the "|" character.`, section)
      return false
    }
    return true
  }

  checkField('college', 'college_code', settings?.college_code, 'College code')
  checkField('college', 'college_name', settings?.college_name, 'College name')

  const year = String(timetable?.academic_year ?? timetable?.academicYear ?? '').trim()
  if (!year) {
    add('timetable', 'academic_year', 'missing', 'Academic year is missing.')
  } else {
    const check = validateAcademicYear(year)
    if (!check.ok) add('timetable', 'academic_year', 'invalid', check.error)
  }

  const semesterType = timetable?.semester_type ?? timetable?.semesterType
  if (!String(semesterType ?? '').trim()) {
    add('timetable', 'semester_type', 'missing', 'Semester type (Odd or Even) is missing.')
  } else if (!normalizeSemesterType(semesterType)) {
    add('timetable', 'semester_type', 'invalid', 'Semester type must be Odd or Even.')
  }

  for (const section of sections ?? []) {
    checkField('section', 'course', section.course, 'Course', section)
    checkField('section', 'branch', section.branch, 'Branch', section)
  }

  return missing
}
