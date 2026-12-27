// publishHygiene.js — pure code-hygiene report for master data.
// It finds teacher/subject/venue codes that differ only by case or spacing and
// codes that are empty or contain "|". It never merges or rewrites anything.
// Unit-tested in tests/publish-hygiene.test.js.

import { hasForbiddenCharacter, normalizeCode } from './publishIdentity.js'

const KIND_LABELS = { teacher: 'Teacher', subject: 'Subject', venue: 'Venue' }

/**
 * input = { teachers = [], subjects = [], venues = [] }, each row { id, code }.
 * Returns a list of issues:
 *   { level: 'error'|'warning', code, kind, normalized?, entries?, id?, message }
 * Teachers whose codes become identical after normalizeCode are an ERROR.
 * Subject and venue variants are warnings. Empty codes and codes with "|" are
 * errors for every kind.
 */
export function buildHygieneReport({ teachers = [], subjects = [], venues = [] } = {}) {
  const issues = []

  for (const [kind, rows] of [
    ['teacher', teachers],
    ['subject', subjects],
    ['venue', venues]
  ]) {
    const label = KIND_LABELS[kind]
    const groups = new Map()

    for (const row of rows ?? []) {
      const raw = String(row?.code ?? '')
      const code = raw.trim()
      if (!code) {
        issues.push({
          level: 'error',
          code: 'invalid-code',
          kind,
          id: row?.id ?? null,
          entries: [{ id: row?.id ?? null, code: raw }],
          message: `${label} #${row?.id ?? '?'} has an empty code.`
        })
        continue
      }
      if (hasForbiddenCharacter(code)) {
        issues.push({
          level: 'error',
          code: 'invalid-code',
          kind,
          id: row?.id ?? null,
          entries: [{ id: row?.id ?? null, code }],
          message: `${label} code "${code}" contains the "|" character.`
        })
        continue
      }
      const normalized = normalizeCode(code)
      // Grouping also ignores spaces inside a code ("BCS 501" ~ "BCS501").
      const groupKey = normalized.replace(/\s+/g, '')
      if (!groups.has(groupKey)) groups.set(groupKey, [])
      groups.get(groupKey).push({ id: row?.id ?? null, code, normalized })
    }

    for (const entries of groups.values()) {
      if (entries.length < 2) continue
      const codes = entries.map((entry) => `"${entry.code}"`).join(' and ')
      const normalizedValues = new Set(entries.map((entry) => entry.normalized))
      const sameAfterNormalize = normalizedValues.size === 1
      const normalized = entries[0].normalized.replace(/\s+/g, '')
      if (kind === 'teacher' && sameAfterNormalize) {
        issues.push({
          level: 'error',
          code: 'teacher-code-collision',
          kind,
          normalized,
          entries,
          message: `Teacher codes ${codes} become identical after normalization ("${normalized}"). Rename or merge them before publishing.`
        })
      } else {
        issues.push({
          level: 'warning',
          code: 'code-variant',
          kind,
          normalized,
          entries,
          message: `${label} codes ${codes} differ only by case or spacing.`
        })
      }
    }
  }

  return issues
}
