import { describe, expect, it } from 'vitest'
import {
  buildSectionKey,
  buildTeacherKey,
  getIdentityStatus,
  normalizeCode,
  suggestAcademicYear,
  validateAcademicYear
} from '../desktop-shared/publishIdentity.js'

describe('publish identity', () => {
  it('normalizeCode trims, collapses whitespace and uppercases', () => {
    expect(normalizeCode('  b.tech   cse ')).toBe('B.TECH CSE')
    expect(normalizeCode('kn')).toBe('KN')
    expect(normalizeCode(null)).toBe('')
    expect(normalizeCode(undefined)).toBe('')
  })

  it('validateAcademicYear accepts only consecutive YYYY-YYYY years', () => {
    expect(validateAcademicYear('2026-2027')).toEqual({ ok: true, error: null })
    expect(validateAcademicYear(' 2026-2027 ').ok).toBe(true)
    expect(validateAcademicYear('2026-2028').ok).toBe(false)
    expect(validateAcademicYear('2026-27').ok).toBe(false)
    expect(validateAcademicYear('2026/2027').ok).toBe(false)
    expect(validateAcademicYear('').ok).toBe(false)
    expect(validateAcademicYear(null).ok).toBe(false)
  })

  it('suggestAcademicYear follows the June cutoff and never invents a year', () => {
    expect(suggestAcademicYear('2026-07-14')).toBe('2026-2027')
    expect(suggestAcademicYear('2026-06-01')).toBe('2026-2027')
    expect(suggestAcademicYear('2026-05-31')).toBe('2025-2026')
    expect(suggestAcademicYear('2026-01-10')).toBe('2025-2026')
    expect(suggestAcademicYear('')).toBeNull()
    expect(suggestAcademicYear('not-a-date')).toBeNull()
  })

  it('buildSectionKey joins COLLEGE|COURSE|BRANCH|SEMESTER|SECTION|ACADEMICYEAR', () => {
    expect(
      buildSectionKey({
        collegeCode: ' mit ',
        course: 'b.tech',
        branch: ' cse',
        semester: 5,
        section: 'b',
        academicYear: '2026-2027'
      })
    ).toBe('MIT|B.TECH|CSE|5|B|2026-2027')
    expect(
      buildSectionKey({
        collegeCode: 'MIT',
        course: '  cse ',
        branch: 'data   science',
        semester: '3',
        section: 'a',
        academicYear: '2026-2027'
      })
    ).toBe('MIT|CSE|DATA SCIENCE|3|A|2026-2027')
  })

  it('buildTeacherKey joins COLLEGE|TEACHERCODE|ACADEMICYEAR|SEMESTERTYPE', () => {
    expect(
      buildTeacherKey({
        collegeCode: 'mit',
        teacherCode: ' kn ',
        academicYear: '2026-2027',
        semesterType: 'odd'
      })
    ).toBe('MIT|KN|2026-2027|ODD')
    expect(
      buildTeacherKey({
        collegeCode: 'mit',
        teacherCode: 'kn',
        academicYear: '2026-2027',
        semesterType: 'EVEN'
      })
    ).toBe('MIT|KN|2026-2027|EVEN')
  })

  it('rejects "|" in any key field and missing or invalid parts', () => {
    expect(() =>
      buildSectionKey({
        collegeCode: 'MI|T',
        course: 'B.TECH',
        branch: 'CSE',
        semester: 5,
        section: 'B',
        academicYear: '2026-2027'
      })
    ).toThrow(/\|/)
    expect(() =>
      buildSectionKey({
        collegeCode: 'MIT',
        course: 'B.TECH',
        branch: 'CSE',
        semester: 5,
        section: 'B|1',
        academicYear: '2026-2027'
      })
    ).toThrow(/\|/)
    expect(() =>
      buildTeacherKey({
        collegeCode: 'MIT',
        teacherCode: 'K|N',
        academicYear: '2026-2027',
        semesterType: 'ODD'
      })
    ).toThrow(/\|/)
    expect(() =>
      buildTeacherKey({
        collegeCode: 'MIT',
        teacherCode: '',
        academicYear: '2026-2027',
        semesterType: 'ODD'
      })
    ).toThrow(/required/i)
    expect(() =>
      buildTeacherKey({
        collegeCode: 'MIT',
        teacherCode: 'KN',
        academicYear: '2026-2027',
        semesterType: 'BOTH'
      })
    ).toThrow(/Odd or Even/i)
    expect(() =>
      buildSectionKey({
        collegeCode: 'MIT',
        course: 'B.TECH',
        branch: 'CSE',
        semester: 5,
        section: 'B',
        academicYear: '2026-2028'
      })
    ).toThrow(/consecutive/i)
  })

  it('getIdentityStatus lists exactly what is missing per section', () => {
    const sections = [
      { id: 1, semester: 5, name: 'A', course: 'B.TECH', branch: null },
      { id: 2, semester: 5, name: 'B', course: null, branch: 'CSE|X' }
    ]
    const missing = getIdentityStatus({
      timetable: { id: 1, academic_year: null },
      sections,
      settings: { college_code: null, college_name: 'Moradabad Institute of Technology' }
    })
    const summary = missing.map((entry) => [entry.scope, entry.field, entry.reason, entry.section_id])
    expect(summary).toEqual([
      ['college', 'college_code', 'missing', null],
      ['timetable', 'academic_year', 'missing', null],
      ['timetable', 'semester_type', 'missing', null],
      ['section', 'branch', 'missing', 1],
      ['section', 'course', 'missing', 2],
      ['section', 'branch', 'invalid', 2]
    ])
    expect(missing.find((entry) => entry.section_id === 1).section).toBe('Sem 5-A')
    expect(missing.find((entry) => entry.field === 'branch' && entry.reason === 'invalid').message).toMatch(
      /\|/
    )
  })

  it('getIdentityStatus is empty when every identity field is filled', () => {
    expect(
      getIdentityStatus({
        timetable: { id: 1, academic_year: '2026-2027', semester_type: 'ODD' },
        sections: [{ id: 1, semester: 5, name: 'B', course: 'B.TECH', branch: 'CSE' }],
        settings: { college_code: 'MIT', college_name: 'Moradabad Institute of Technology' }
      })
    ).toEqual([])
  })
})
