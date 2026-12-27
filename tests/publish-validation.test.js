import { describe, expect, it } from 'vitest'
import { validatePublishReadiness } from '../desktop-shared/publishValidation.js'

function baseSnapshot() {
  return {
    timetable: {
      id: 1,
      title: 'Students Timetable 2026-27',
      academic_year: '2026-2027',
      semester_type: 'ODD',
      start_time: '09:00',
      period_minutes: 60,
      lunch_minutes: 55,
      period_count: 6
    },
    settings: {
      college_code: 'MIT',
      college_name: 'Moradabad Institute of Technology'
    },
    sections: [
      { id: 10, timetable_id: 1, semester: 5, name: 'B', course: 'B.TECH', branch: 'CSE' }
    ],
    slots: [
      {
        id: 100,
        section_id: 10,
        day: 1,
        start_period: 1,
        span: 1,
        kind: 'L',
        subject_id: 1,
        venue_id: 1,
        teacher_ids: [1],
        batch_no: null,
        elective_group: null,
        merge_group: null,
        constraint_override: 0
      }
    ],
    teachers: [{ id: 1, code: 'KN', name: 'Ms. Kanchan' }],
    subjects: [{ id: 1, code: 'BCS501', name: 'DBMS' }],
    venues: [{ id: 1, code: 'B-321', name: null, kind: 'classroom' }],
    otherTimetables: []
  }
}

function codes(issues) {
  return issues.map((issue) => `${issue.level}:${issue.code}`)
}

describe('publish readiness validator', () => {
  it('a complete, clean snapshot has no issues', () => {
    expect(validatePublishReadiness(baseSnapshot())).toEqual([])
  })

  it('reports missing identity per field and per section', () => {
    const snapshot = baseSnapshot()
    snapshot.settings = { college_code: null, college_name: null }
    snapshot.timetable.academic_year = null
    snapshot.sections[0].course = null
    snapshot.sections[0].branch = ' '
    const issues = validatePublishReadiness(snapshot)
    const missing = issues.filter((issue) => issue.code === 'missing-identity')
    expect(missing).toHaveLength(5)
    expect(missing.map((issue) => issue.ref.field).sort()).toEqual([
      'academic_year',
      'branch',
      'college_code',
      'college_name',
      'course'
    ])
    expect(missing.every((issue) => issue.level === 'error')).toBe(true)
  })

  it('reports invalid identity values (bad academic year, "|" in a field)', () => {
    const snapshot = baseSnapshot()
    snapshot.timetable.academic_year = '2026-2028'
    snapshot.sections[0].course = 'B|TECH'
    const issues = validatePublishReadiness(snapshot)
    const invalid = issues.filter((issue) => issue.code === 'invalid-identity')
    expect(invalid).toHaveLength(2)
    expect(invalid.every((issue) => issue.level === 'error')).toBe(true)
  })

  it('reports duplicate schedule keys across two timetables', () => {
    const snapshot = baseSnapshot()
    snapshot.otherTimetables = [
      {
        id: 2,
        title: 'Copy 2026-27',
        academic_year: '2026-2027',
        sections: [
          { id: 20, timetable_id: 2, semester: 5, name: 'B', course: 'B.TECH', branch: 'CSE' }
        ]
      }
    ]
    const issues = validatePublishReadiness(snapshot)
    const duplicate = issues.filter((issue) => issue.code === 'duplicate-schedule-key')
    expect(duplicate).toHaveLength(1)
    expect(duplicate[0].level).toBe('error')
    expect(duplicate[0].ref.schedule_key).toBe('MIT|B.TECH|CSE|5|B|2026-2027')
    expect(duplicate[0].ref.timetable_ids).toEqual([1, 2])
    expect(duplicate[0].message).toContain('Copy 2026-27')
  })

  it('reports slots beyond period_count (SQL CHECK only knows 8)', () => {
    const snapshot = baseSnapshot()
    snapshot.slots[0].start_period = 7
    const issues = validatePublishReadiness(snapshot)
    expect(codes(issues)).toContain('error:slot-beyond-periods')
  })

  it('treats a slot crossing lunch as a warning, not an error', () => {
    const snapshot = baseSnapshot()
    snapshot.slots = [
      { ...snapshot.slots[0], id: 101, start_period: 4, span: 2, kind: 'P', venue_id: 1 }
    ]
    const issues = validatePublishReadiness(snapshot)
    const lunch = issues.find((issue) => issue.code === 'slot-crosses-lunch')
    expect(lunch.level).toBe('warning')
    expect(issues.some((issue) => issue.level === 'error')).toBe(false)
  })

  it('reports missing venue, subject and teacher on L/T/P slots', () => {
    const snapshot = baseSnapshot()
    snapshot.slots[0] = {
      ...snapshot.slots[0],
      venue_id: null,
      subject_id: null,
      teacher_ids: []
    }
    const issues = validatePublishReadiness(snapshot)
    expect(codes(issues)).toEqual(
      expect.arrayContaining(['error:missing-venue', 'error:missing-subject', 'error:missing-teacher'])
    )
  })

  it('does not require venue, subject or teacher on ACTIVITY slots', () => {
    const snapshot = baseSnapshot()
    snapshot.slots[0] = {
      ...snapshot.slots[0],
      kind: 'ACTIVITY',
      label: 'Sports',
      subject_id: null,
      venue_id: null,
      teacher_ids: []
    }
    expect(validatePublishReadiness(snapshot)).toEqual([])
  })

  it('reports constraint_override=1 and a section with no slots as warnings', () => {
    const snapshot = baseSnapshot()
    snapshot.slots[0].constraint_override = 1
    snapshot.sections.push({
      id: 11,
      timetable_id: 1,
      semester: 5,
      name: 'A',
      course: 'B.TECH',
      branch: 'CSE'
    })
    const issues = validatePublishReadiness(snapshot)
    const override = issues.find((issue) => issue.code === 'constraint-override')
    const empty = issues.find((issue) => issue.code === 'empty-section')
    expect(override.level).toBe('warning')
    expect(empty.level).toBe('warning')
    expect(empty.ref.section_id).toBe(11)
    expect(issues.some((issue) => issue.level === 'error')).toBe(false)
  })

  it('reports teacher, venue and section double-booking', () => {
    const snapshot = baseSnapshot()
    snapshot.sections.push({
      id: 11,
      timetable_id: 1,
      semester: 5,
      name: 'A',
      course: 'B.TECH',
      branch: 'CSE'
    })
    snapshot.slots = [
      { ...snapshot.slots[0], id: 100, section_id: 10 },
      { ...snapshot.slots[0], id: 101, section_id: 11 }
    ]
    const issues = validatePublishReadiness(snapshot)
    expect(codes(issues)).toEqual(
      expect.arrayContaining([
        'error:teacher-double-booked',
        'error:venue-double-booked'
      ])
    )

    const sameSection = baseSnapshot()
    sameSection.slots = [
      { ...sameSection.slots[0], id: 100, day: 1, start_period: 1 },
      { ...sameSection.slots[0], id: 101, day: 1, start_period: 1, teacher_ids: [2], venue_id: 2 }
    ]
    sameSection.teachers.push({ id: 2, code: 'PAG', name: 'Ms. Prachi Agarwal' })
    sameSection.venues.push({ id: 2, code: 'B-317', name: null, kind: 'classroom' })
    expect(codes(validatePublishReadiness(sameSection))).toContain('error:section-double-booked')
  })

  it('allows overlaps inside one merge_group and inside one elective_group', () => {
    const merged = baseSnapshot()
    merged.sections.push({
      id: 11,
      timetable_id: 1,
      semester: 5,
      name: 'A',
      course: 'B.TECH',
      branch: 'CSE'
    })
    merged.slots = [
      { ...merged.slots[0], id: 100, section_id: 10, merge_group: 'G1' },
      { ...merged.slots[0], id: 101, section_id: 11, merge_group: 'G1' }
    ]
    expect(validatePublishReadiness(merged)).toEqual([])

    const electives = baseSnapshot()
    electives.slots = [
      { ...electives.slots[0], id: 100, elective_group: 'E1' },
      {
        ...electives.slots[0],
        id: 101,
        subject_id: 2,
        elective_group: 'E1',
        teacher_ids: [2],
        venue_id: 2
      }
    ]
    electives.subjects.push({ id: 2, code: 'HTCS501', name: 'Data Encryption' })
    electives.teachers.push({ id: 2, code: 'ASP', name: 'Ms. Ashu Pal' })
    electives.venues.push({ id: 2, code: 'B-318', name: null, kind: 'classroom' })
    expect(validatePublishReadiness(electives)).toEqual([])
  })

  it('reports teacher code collisions and empty or "|" codes as errors', () => {
    const snapshot = baseSnapshot()
    snapshot.teachers = [
      { id: 1, code: 'KN', name: 'Ms. Kanchan' },
      { id: 2, code: ' kn ', name: 'Duplicate' }
    ]
    snapshot.subjects.push({ id: 2, code: 'B|CS', name: 'Bad code' })
    snapshot.venues.push({ id: 3, code: '   ', name: 'Empty code', kind: 'classroom' })
    const issues = validatePublishReadiness(snapshot)
    expect(codes(issues)).toEqual(
      expect.arrayContaining([
        'error:teacher-code-collision',
        'error:invalid-code',
        'error:invalid-code'
      ])
    )
    expect(issues.filter((issue) => issue.code === 'invalid-code')).toHaveLength(2)
  })
})
