// tests/fixtures/publish-snapshot.js
// Known snapshot used to generate and verify publish-contract fixtures.
// Non-default timing: 09:00 start, 60 minute lectures, 55 minute lunch, 6 periods.
//   P1 09:00-10:00, P2 10:00-11:00, P3 11:00-12:00, P4 12:00-13:00,
//   lunch 13:00-13:55, P5 13:55-14:55, P6 14:55-15:55.

export const LIFECYCLE = Object.freeze({
  isPublished: true,
  revision: 1,
  publishedAt: '2026-12-25T10:30:00.000Z'
})

export function makeSnapshot() {
  return {
    timetable: {
      id: 1,
      title: 'Students Timetable 2026-27 (Odd Semester)',
      effective_from: '2026-07-14',
      coordinator: 'Ms. Kanchan',
      convener: 'Dr. Lalit Mohan Trivedi',
      academic_year: '2026-2027',
      semester_type: 'ODD',
      start_time: '09:00',
      period_minutes: 60,
      lunch_minutes: 55,
      period_count: 6
    },
    settings: {
      college_code: 'XYZ',
      college_name: 'XYZ Institute of Technology'
    },
    sections: [
      {
        id: 10,
        timetable_id: 1,
        semester: 5,
        name: 'B',
        class_oc: 'Ms. Prachi Gupta',
        counselors: 'Ms. Deepali Agarwal, Mr. Mohd. Ilyas',
        course: 'btech',
        branch: 'cse'
      },
      {
        id: 11,
        timetable_id: 1,
        semester: 5,
        name: 'C',
        class_oc: null,
        counselors: null,
        course: 'BTECH',
        branch: 'CSE'
      },
      {
        id: 12,
        timetable_id: 1,
        semester: 3,
        name: 'A',
        class_oc: null,
        counselors: '',
        course: 'btech',
        branch: 'ece'
      }
    ],
    teachers: [
      { id: 1, code: 'KN', name: 'Ms. Kanchan' },
      { id: 2, code: 'PAG', name: 'Ms. Prachi Gupta' },
      { id: 3, code: 'ATS', name: 'Dr. Amit Sharma' },
      { id: 4, code: 'VB', name: 'Dr. V. Bansal' },
      { id: 5, code: 'RUG', name: 'Mr. R. Gupta' },
      { id: 6, code: 'ROS', name: 'Mr. Roshan' }
    ],
    subjects: [
      { id: 1, code: 'BCS501', name: 'Database Management System' },
      { id: 2, code: 'BCS551', name: 'DBMS Lab' },
      { id: 3, code: 'MNPM501', name: 'Elective A' },
      { id: 4, code: 'HTCS501', name: 'Elective B' },
      { id: 5, code: 'AEC301', name: 'Signals' }
    ],
    venues: [
      { id: 1, code: 'B-321', name: null, kind: 'classroom' },
      { id: 2, code: 'LAB-2', name: null, kind: 'lab' },
      { id: 3, code: 'LAB-3', name: null, kind: 'lab' },
      { id: 4, code: 'B-322', name: null, kind: 'classroom' },
      { id: 5, code: 'B-318', name: null, kind: 'classroom' }
    ],
    slots: [
      // Section B (5-B)
      {
        id: 100,
        section_id: 10,
        day: 1,
        start_period: 1,
        span: 1,
        kind: 'L',
        subject_id: 1,
        batch_no: null,
        elective_group: null,
        venue_id: 1,
        label: null,
        merge_group: null,
        constraint_override: 0,
        teacher_ids: [1]
      },
      {
        id: 101,
        section_id: 10,
        day: 1,
        start_period: 3,
        span: 2,
        kind: 'P',
        subject_id: 2,
        batch_no: 1,
        elective_group: null,
        venue_id: 2,
        label: null,
        merge_group: null,
        constraint_override: 0,
        teacher_ids: [2, 3]
      },
      {
        id: 102,
        section_id: 10,
        day: 1,
        start_period: 3,
        span: 2,
        kind: 'P',
        subject_id: 2,
        batch_no: 2,
        elective_group: null,
        venue_id: 3,
        label: null,
        merge_group: null,
        constraint_override: 0,
        teacher_ids: [1]
      },
      {
        id: 103,
        section_id: 10,
        day: 2,
        start_period: 2,
        span: 1,
        kind: 'L',
        subject_id: 4,
        batch_no: null,
        elective_group: 'E1',
        venue_id: 4,
        label: null,
        merge_group: null,
        constraint_override: 0,
        teacher_ids: [5]
      },
      {
        id: 104,
        section_id: 10,
        day: 2,
        start_period: 2,
        span: 1,
        kind: 'L',
        subject_id: 3,
        batch_no: null,
        elective_group: 'E1',
        venue_id: 1,
        label: null,
        merge_group: null,
        constraint_override: 0,
        teacher_ids: [4]
      },
      {
        id: 105,
        section_id: 10,
        day: 3,
        start_period: 5,
        span: 1,
        kind: 'L',
        subject_id: 1,
        batch_no: null,
        elective_group: null,
        venue_id: 1,
        label: null,
        merge_group: 'M1',
        constraint_override: 0,
        teacher_ids: [1]
      },
      {
        id: 106,
        section_id: 10,
        day: 5,
        start_period: 5,
        span: 1,
        kind: 'ACTIVITY',
        subject_id: null,
        batch_no: null,
        elective_group: null,
        venue_id: null,
        label: 'SUPER - 30',
        merge_group: null,
        constraint_override: 0,
        teacher_ids: []
      },
      // Section C (5-C)
      {
        id: 110,
        section_id: 11,
        day: 1,
        start_period: 1,
        span: 1,
        kind: 'L',
        subject_id: 1,
        batch_no: null,
        elective_group: null,
        venue_id: 4,
        label: null,
        merge_group: null,
        constraint_override: 0,
        teacher_ids: [2]
      },
      {
        id: 111,
        section_id: 11,
        day: 2,
        start_period: 1,
        span: 1,
        kind: 'L',
        subject_id: 1,
        batch_no: null,
        elective_group: null,
        venue_id: 1,
        label: null,
        merge_group: null,
        constraint_override: 0,
        teacher_ids: [2]
      },
      {
        id: 112,
        section_id: 11,
        day: 3,
        start_period: 5,
        span: 1,
        kind: 'L',
        subject_id: 1,
        batch_no: null,
        elective_group: null,
        venue_id: 1,
        label: null,
        merge_group: 'M1',
        constraint_override: 0,
        teacher_ids: [1]
      },
      {
        id: 113,
        section_id: 11,
        day: 4,
        start_period: 5,
        span: 1,
        kind: 'ACTIVITY',
        subject_id: null,
        batch_no: null,
        elective_group: null,
        venue_id: null,
        label: 'Sports',
        merge_group: null,
        constraint_override: 0,
        teacher_ids: []
      },
      // Section A (3-A, ECE)
      {
        id: 120,
        section_id: 12,
        day: 1,
        start_period: 2,
        span: 1,
        kind: 'L',
        subject_id: 5,
        batch_no: null,
        elective_group: null,
        venue_id: 5,
        label: null,
        merge_group: null,
        constraint_override: 0,
        teacher_ids: [3]
      },
      {
        id: 121,
        section_id: 12,
        day: 5,
        start_period: 1,
        span: 1,
        kind: 'ACTIVITY',
        subject_id: null,
        batch_no: null,
        elective_group: null,
        venue_id: null,
        label: 'Library',
        merge_group: null,
        constraint_override: 0,
        teacher_ids: []
      }
    ],
    otherTimetables: []
  }
}

export function cloneSnapshot(snapshot = makeSnapshot()) {
  return JSON.parse(JSON.stringify(snapshot))
}
