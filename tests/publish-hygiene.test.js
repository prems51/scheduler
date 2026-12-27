import { describe, expect, it } from 'vitest'
import { buildHygieneReport } from '../desktop-shared/publishHygiene.js'

describe('publish hygiene report', () => {
  it('reports teacher codes that become identical after normalization as errors', () => {
    const issues = buildHygieneReport({
      teachers: [
        { id: 1, code: 'KN' },
        { id: 2, code: 'kn' },
        { id: 3, code: 'PAG' }
      ],
      subjects: [],
      venues: []
    })
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({
      level: 'error',
      code: 'teacher-code-collision',
      kind: 'teacher',
      normalized: 'KN'
    })
    expect(issues[0].entries.map((entry) => entry.code)).toEqual(['KN', 'kn'])
  })

  it('reports subject and venue spacing variants as warnings without rewriting them', () => {
    const teachers = []
    const subjects = [
      { id: 1, code: 'BCS 501' },
      { id: 2, code: 'BCS501' }
    ]
    const venues = [
      { id: 1, code: 'B-321' },
      { id: 2, code: 'b-321' }
    ]
    const snapshot = JSON.stringify({ teachers, subjects, venues })
    const issues = buildHygieneReport({ teachers, subjects, venues })
    expect(JSON.stringify({ teachers, subjects, venues })).toBe(snapshot)

    const subjectIssue = issues.find((entry) => entry.kind === 'subject')
    expect(subjectIssue).toMatchObject({ level: 'warning', code: 'code-variant', normalized: 'BCS501' })
    const venueIssue = issues.find((entry) => entry.kind === 'venue')
    expect(venueIssue).toMatchObject({ level: 'warning', code: 'code-variant', normalized: 'B-321' })
  })

  it('reports empty codes and codes with "|" as errors for every kind', () => {
    const issues = buildHygieneReport({
      teachers: [{ id: 1, code: '   ' }, { id: 2, code: 'K|N' }],
      subjects: [{ id: 3, code: 'BCS|501' }],
      venues: [{ id: 4, code: '' }]
    })
    expect(issues).toHaveLength(4)
    expect(issues.every((issue) => issue.level === 'error')).toBe(true)
    expect(issues.every((issue) => issue.code === 'invalid-code')).toBe(true)
    expect(issues.map((issue) => issue.kind).sort()).toEqual([
      'subject',
      'teacher',
      'teacher',
      'venue'
    ])
  })

  it('returns no issues for clean data', () => {
    expect(
      buildHygieneReport({
        teachers: [{ id: 1, code: 'KN' }, { id: 2, code: 'PAG' }],
        subjects: [{ id: 1, code: 'BCS501' }],
        venues: [{ id: 1, code: 'B-321' }]
      })
    ).toEqual([])
  })
})
