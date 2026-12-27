import Ajv from 'ajv'
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  DAY_KEYS,
  buildSectionDoc,
  buildTeacherDoc
} from '../desktop-shared/publishPayload.js'
import { validatePublishReadiness } from '../desktop-shared/publishValidation.js'
import {
  canonicalJson,
  contentHashOf,
  stripLifecycleFields,
  withPublishMetadata
} from '../src/main/publishHash.js'
import {
  buildSectionPayload,
  buildTeacherPayload,
  buildTimetablePayloads,
  teacherIdsUsedInSnapshot
} from '../src/main/publishPayloads.js'
import { LIFECYCLE, cloneSnapshot, makeSnapshot } from './fixtures/publish-snapshot.js'

const here = dirname(fileURLToPath(import.meta.url))
const contractDir = join(here, '..', 'publish-contract')
const fixtureDir = join(contractDir, 'fixtures')

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function fixture(name) {
  return readJson(join(fixtureDir, name))
}

const ajv = new Ajv({ allErrors: true, strict: false })
const validateSection = ajv.compile(readJson(join(contractDir, 'section.schema.json')))
const validateTeacher = ajv.compile(readJson(join(contractDir, 'teacher.schema.json')))

const VALID_SECTIONS = [
  'section-valid-example-12-1.json',
  'section-valid-sem5-b.json',
  'section-valid-sem5-c.json',
  'section-valid-sem3-a-ece.json'
]
const VALID_TEACHERS = ['teacher-valid-example-12-2.json', 'teacher-valid-kn.json']
const INVALID_SECTIONS = ['section-invalid-activity-with-teacher.json']
const INVALID_TEACHERS = ['teacher-invalid-batch-at-entry.json']

function allLectures(doc) {
  return DAY_KEYS.flatMap((day) => doc[day] ?? [])
}

function hashOfSection(snapshot, sectionId) {
  return buildSectionPayload(snapshot, sectionId, LIFECYCLE).contentHash
}

function hashOfTeacher(snapshot, teacherId) {
  return buildTeacherPayload(snapshot, teacherId, LIFECYCLE).contentHash
}

describe('publish contract artifacts', () => {
  it('validates every valid fixture and rejects the invalid fixtures', () => {
    for (const name of VALID_SECTIONS) {
      const ok = validateSection(fixture(name))
      expect(ok, `${name}: ${JSON.stringify(validateSection.errors)}`).toBe(true)
    }
    for (const name of VALID_TEACHERS) {
      const ok = validateTeacher(fixture(name))
      expect(ok, `${name}: ${JSON.stringify(validateTeacher.errors)}`).toBe(true)
    }
    for (const name of INVALID_SECTIONS) {
      expect(validateSection(fixture(name)), name).toBe(false)
    }
    for (const name of INVALID_TEACHERS) {
      expect(validateTeacher(fixture(name)), name).toBe(false)
    }
  })

  it('the known snapshot builds exactly the generated fixtures', () => {
    const snapshot = makeSnapshot()
    expect(buildSectionPayload(snapshot, 10, LIFECYCLE)).toEqual(
      fixture('section-valid-sem5-b.json')
    )
    expect(buildSectionPayload(snapshot, 11, LIFECYCLE)).toEqual(
      fixture('section-valid-sem5-c.json')
    )
    expect(buildSectionPayload(snapshot, 12, LIFECYCLE)).toEqual(
      fixture('section-valid-sem3-a-ece.json')
    )
    expect(buildTeacherPayload(snapshot, 1, LIFECYCLE)).toEqual(fixture('teacher-valid-kn.json'))

    // The pure builders produce the fixture content (without lifecycle fields).
    expect(stripLifecycleFields(fixture('section-valid-sem5-b.json'))).toEqual(
      buildSectionDoc(snapshot, 10)
    )
    expect(stripLifecycleFields(fixture('teacher-valid-kn.json'))).toEqual(
      buildTeacherDoc(snapshot, 1)
    )
  })

  it('every built payload validates against its JSON schema', () => {
    const payloads = buildTimetablePayloads(makeSnapshot(), LIFECYCLE)
    expect(payloads.sections).toHaveLength(3)
    expect(payloads.teachers).toHaveLength(5)
    for (const entry of payloads.sections) {
      expect(validateSection(entry.doc), JSON.stringify(validateSection.errors)).toBe(true)
    }
    for (const entry of payloads.teachers) {
      expect(validateTeacher(entry.doc), JSON.stringify(validateTeacher.errors)).toBe(true)
    }
    expect(payloads.teachers.map((entry) => entry.doc.scheduleKey)).toEqual([
      'XYZ|ATS|2026-2027|ODD',
      'XYZ|KN|2026-2027|ODD',
      'XYZ|PAG|2026-2027|ODD',
      'XYZ|RUG|2026-2027|ODD',
      'XYZ|VB|2026-2027|ODD'
    ])
    expect(payloads.teachers.some((entry) => entry.doc.teacherCode === 'ROS')).toBe(false)
    expect([...teacherIdsUsedInSnapshot(makeSnapshot())].sort()).toEqual(['1', '2', '3', '4', '5'])
  })

  it('the known snapshot is publish-ready (no validation errors)', () => {
    const issues = validatePublishReadiness(makeSnapshot())
    expect(issues.filter((issue) => issue.level === 'error')).toEqual([])
  })
})

describe('publish payload builders', () => {
  it('keeps ordering deterministic when snapshot arrays arrive in another order', () => {
    const snapshot = makeSnapshot()
    const reversed = cloneSnapshot(snapshot)
    reversed.sections.reverse()
    reversed.teachers.reverse()
    reversed.subjects.reverse()
    reversed.venues.reverse()
    reversed.slots.reverse()

    const normal = buildTimetablePayloads(snapshot, LIFECYCLE)
    const mixed = buildTimetablePayloads(reversed, LIFECYCLE)
    expect(mixed).toEqual(normal)

    const sectionB = buildSectionDoc(snapshot, 10)
    expect(sectionB.monday.map((lecture) => [lecture.startTime, lecture.typeOf, lecture.subject, lecture.batch ?? ''])).toEqual([
      ['09:00', 'L', 'BCS501', ''],
      ['11:00', 'P', 'BCS551', 'B1'],
      ['11:00', 'P', 'BCS551', 'B2']
    ])
    expect(sectionB.tuesday.map((lecture) => lecture.subject)).toEqual(['HTCS501', 'MNPM501'])
    expect(sectionB.subjects.map((row) => row.code)).toEqual([
      'BCS501',
      'BCS551',
      'HTCS501',
      'MNPM501'
    ])
    expect(sectionB.teachers.map((row) => row.code)).toEqual(['ATS', 'KN', 'PAG', 'RUG', 'VB'])
  })

  it('normalizes codes and omits empty optional fields', () => {
    const snapshot = makeSnapshot()
    const sectionA = buildSectionDoc(snapshot, 12)
    expect(sectionA).toMatchObject({
      scheduleKey: 'XYZ|BTECH|ECE|3|A|2026-2027',
      college: 'XYZ',
      collegeName: 'XYZ Institute of Technology',
      course: 'BTECH',
      branch: 'ECE',
      section: 'A',
      semester: 3
    })
    expect('classOC' in sectionA).toBe(false)
    expect('counselors' in sectionA).toBe(false)
    expect(sectionA.friday[0]).toMatchObject({ subject: 'Library', typeOf: 'A' })

    const sectionB = buildSectionDoc(snapshot, 10)
    expect(sectionB.classOC).toBe('Ms. Prachi Gupta')
    expect(sectionB.counselors).toBe('Ms. Deepali Agarwal, Mr. Mohd. Ilyas')

    const teacherKn = buildTeacherDoc(snapshot, 1)
    expect('subjects' in teacherKn).toBe(false)
    expect('teachers' in teacherKn).toBe(false)
    expect(teacherKn.scheduleKey).toBe('XYZ|KN|2026-2027|ODD')
  })

  it('handles batches and elective groups', () => {
    const snapshot = makeSnapshot()
    const sectionB = buildSectionDoc(snapshot, 10)
    const labs = sectionB.monday.filter((lecture) => lecture.typeOf === 'P')
    expect(labs.map((lecture) => [lecture.batch, lecture.teachers, lecture.venue])).toEqual([
      ['B1', ['ATS', 'PAG'], 'LAB-2'],
      ['B2', ['KN'], 'LAB-3']
    ])
    const electives = sectionB.tuesday
    expect(electives.map((lecture) => [lecture.subject, lecture.electiveGroup])).toEqual([
      ['HTCS501', 'E1'],
      ['MNPM501', 'E1']
    ])

    // Teacher docs carry the batch inside classes, not at entry level.
    const pagMonday = buildTeacherDoc(snapshot, 2).monday
    const labEntry = pagMonday.find((lecture) => lecture.typeOf === 'P')
    expect(labEntry.classes).toEqual([
      { course: 'BTECH', branch: 'CSE', semester: 5, section: 'B', batch: 'B1' }
    ])
    expect('batch' in labEntry).toBe(false)

    const knLab = buildTeacherDoc(snapshot, 1).monday.find((lecture) => lecture.typeOf === 'P')
    expect(knLab.classes).toEqual([
      { course: 'BTECH', branch: 'CSE', semester: 5, section: 'B', batch: 'B2' }
    ])
  })

  it('produces one teacher entry for a merged lecture', () => {
    const snapshot = makeSnapshot()
    const teacherKn = buildTeacherDoc(snapshot, 1)
    expect(teacherKn.wednesday).toHaveLength(1)
    expect(teacherKn.wednesday[0]).toEqual({
      subject: 'BCS501',
      subjectName: 'Database Management System',
      typeOf: 'L',
      startTime: '13:55',
      endTime: '14:55',
      venue: 'B-321',
      classes: [
        { course: 'BTECH', branch: 'CSE', semester: 5, section: 'B' },
        { course: 'BTECH', branch: 'CSE', semester: 5, section: 'C' }
      ]
    })
    expect('mergeGroup' in teacherKn.wednesday[0]).toBe(false)

    const sectionB = buildSectionDoc(snapshot, 10)
    expect(sectionB.wednesday[0]).toMatchObject({ mergeGroup: 'M1', mergedWith: ['C'] })
    const sectionC = buildSectionDoc(snapshot, 11)
    expect(sectionC.wednesday[0]).toMatchObject({ mergeGroup: 'M1', mergedWith: ['B'] })
  })

  it('keeps activity entries section-only with no teachers or subject name', () => {
    const snapshot = makeSnapshot()
    const sectionB = buildSectionDoc(snapshot, 10)
    expect(sectionB.friday).toEqual([
      {
        subject: 'SUPER - 30',
        typeOf: 'A',
        startTime: '13:55',
        endTime: '14:55',
        teachers: []
      }
    ])
    expect(sectionB.subjects.some((row) => row.code === 'SUPER - 30')).toBe(false)
    expect(buildSectionDoc(snapshot, 11).thursday[0]).toMatchObject({
      subject: 'Sports',
      typeOf: 'A',
      teachers: []
    })
    expect(buildSectionDoc(snapshot, 12).friday[0]).toMatchObject({
      subject: 'Library',
      typeOf: 'A',
      teachers: []
    })

    // Activities never appear in teacher documents.
    for (const teacher of snapshot.teachers) {
      const doc = buildTeacherDoc(snapshot, teacher.id)
      expect(allLectures(doc).some((lecture) => lecture.typeOf === 'A')).toBe(false)
    }
  })

  it('computes times from the timetable timing, including a non-default period count', () => {
    const snapshot = makeSnapshot()
    const sectionB = buildSectionDoc(snapshot, 10)
    expect(sectionB.monday[0]).toMatchObject({ startTime: '09:00', endTime: '10:00' })
    expect(sectionB.monday[1]).toMatchObject({ startTime: '11:00', endTime: '13:00' })
    expect(sectionB.wednesday[0]).toMatchObject({ startTime: '13:55', endTime: '14:55' })
    expect(buildTeacherDoc(snapshot, 1).wednesday[0]).toMatchObject({
      startTime: '13:55',
      endTime: '14:55'
    })

    // A different start time, lecture length, lunch length and 5-period day.
    const custom = cloneSnapshot(snapshot)
    custom.timetable.start_time = '10:00'
    custom.timetable.period_minutes = 45
    custom.timetable.lunch_minutes = 30
    custom.timetable.period_count = 5
    custom.slots = [
      {
        id: 900,
        section_id: 10,
        day: 1,
        start_period: 5,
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
      }
    ]
    expect(buildSectionDoc(custom, 10).monday[0]).toMatchObject({
      startTime: '13:30',
      endTime: '14:15'
    })
    expect(buildTeacherDoc(custom, 1).monday[0]).toMatchObject({
      startTime: '13:30',
      endTime: '14:15'
    })

    // A slot past period_count cannot be published.
    const beyond = cloneSnapshot(custom)
    beyond.slots[0].start_period = 6
    expect(() => buildSectionDoc(beyond, 10)).toThrow(/no clock time/)
  })
})

describe('publish content hash', () => {
  it('canonical JSON sorts keys recursively without whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } })).toBe(
      '{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}'
    )
  })

  it('is stable across runs and ignores lifecycle fields', () => {
    const snapshot = makeSnapshot()
    const doc = buildSectionDoc(snapshot, 10)
    const first = contentHashOf(doc)
    const second = contentHashOf(buildSectionDoc(snapshot, 10))
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    expect(second).toBe(first)

    const published = withPublishMetadata(doc, {
      isPublished: true,
      revision: 1,
      publishedAt: '2026-12-25T10:30:00.000Z'
    })
    const withdrawn = withPublishMetadata(doc, {
      isPublished: false,
      revision: 7,
      publishedAt: '2027-01-01T00:00:00.000Z'
    })
    expect(published.contentHash).toBe(first)
    expect(withdrawn.contentHash).toBe(first)
    expect(contentHashOf(published)).toBe(first)
    expect(contentHashOf(withdrawn)).toBe(first)
    expect('isPublished' in doc).toBe(false)

    // Hash changes when content changes. The teacher document has no title,
    // so a title-only edit changes the section hash but not the teacher hash.
    const renamed = cloneSnapshot(snapshot)
    renamed.timetable.title = 'Renamed timetable'
    expect(contentHashOf(buildSectionDoc(renamed, 10))).not.toBe(first)
    expect(hashOfTeacher(renamed, 1)).toBe(hashOfTeacher(snapshot, 1))

    const changedTeacher = cloneSnapshot(snapshot)
    changedTeacher.teachers.find((teacher) => teacher.id === 1).name = 'Ms. Kanchan Revised'
    expect(contentHashOf(buildSectionDoc(changedTeacher, 10))).not.toBe(first)
    expect(hashOfTeacher(changedTeacher, 1)).not.toBe(hashOfTeacher(snapshot, 1))
  })

  it('editing a section changes only the affected hashes', () => {
    const snapshot = makeSnapshot()
    const edited = cloneSnapshot(snapshot)
    const lecture = edited.slots.find((slot) => slot.id === 100)
    lecture.start_period = 2

    // Section B and teacher KN change.
    expect(hashOfSection(edited, 10)).not.toBe(hashOfSection(snapshot, 10))
    expect(hashOfTeacher(edited, 1)).not.toBe(hashOfTeacher(snapshot, 1))

    // Unrelated section C and teachers PAG / ATS stay identical.
    expect(hashOfSection(edited, 11)).toBe(hashOfSection(snapshot, 11))
    expect(hashOfTeacher(edited, 2)).toBe(hashOfTeacher(snapshot, 2))
    expect(hashOfTeacher(edited, 3)).toBe(hashOfTeacher(snapshot, 3))
  })
})
