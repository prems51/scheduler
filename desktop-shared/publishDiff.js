// publishDiff.js — pure day/lecture-level diff between the published content
// document and the current draft content document. No Electron, no database.

const DAY_KEYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const DAY_LABELS = {
  monday: 'Monday',
  tuesday: 'Tuesday',
  wednesday: 'Wednesday',
  thursday: 'Thursday',
  friday: 'Friday',
  saturday: 'Saturday'
}
const LIFECYCLE_OR_DAYS = new Set([
  '_id',
  'isPublished',
  'revision',
  'publishedAt',
  'contentHash',
  ...DAY_KEYS
])

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue)
  if (value && typeof value === 'object') {
    const sorted = {}
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue
      sorted[key] = stableValue(value[key])
    }
    return sorted
  }
  return value
}

function stableString(value) {
  return JSON.stringify(stableValue(value))
}

function isTeacherLecture(lecture) {
  return Array.isArray(lecture?.classes)
}

function summarizeSectionLecture(lecture) {
  const parts = [
    `${lecture.startTime ?? '?'}–${lecture.endTime ?? '?'}`,
    `${lecture.subject ?? '?'}${lecture.subjectName ? ` (${lecture.subjectName})` : ''}`,
    `[${lecture.typeOf ?? '?'}]`
  ]
  if (lecture.batch) parts.push(`batch ${lecture.batch}`)
  if (lecture.venue) parts.push(`@ ${lecture.venue}`)
  if (Array.isArray(lecture.teachers) && lecture.teachers.length) {
    parts.push(`· ${lecture.teachers.join(', ')}`)
  }
  if (lecture.electiveGroup) parts.push(`elective ${lecture.electiveGroup}`)
  if (lecture.mergeGroup) parts.push(`merge ${lecture.mergeGroup}`)
  return parts.join(' ')
}

function summarizeTeacherLecture(lecture) {
  const parts = [
    `${lecture.startTime ?? '?'}–${lecture.endTime ?? '?'}`,
    `${lecture.subject ?? '?'}${lecture.subjectName ? ` (${lecture.subjectName})` : ''}`,
    `[${lecture.typeOf ?? '?'}]`
  ]
  if (lecture.venue) parts.push(`@ ${lecture.venue}`)
  if (Array.isArray(lecture.classes) && lecture.classes.length) {
    const classes = lecture.classes
      .map((entry) => {
        const section = `${entry.section ?? '?'}${entry.batch ? ` ${entry.batch}` : ''}`
        return `${section} (Sem ${entry.semester ?? '?'})`
      })
      .join(', ')
    parts.push(`· ${classes}`)
  }
  return parts.join(' ')
}

export function summarizeLecture(lecture) {
  if (!lecture || typeof lecture !== 'object') return ''
  return isTeacherLecture(lecture)
    ? summarizeTeacherLecture(lecture)
    : summarizeSectionLecture(lecture)
}

function lectureIdentity(lecture) {
  const base = [
    lecture?.startTime ?? '',
    lecture?.endTime ?? '',
    lecture?.typeOf ?? '',
    lecture?.subject ?? ''
  ]
  if (!isTeacherLecture(lecture)) {
    base.push(lecture?.batch ?? '', lecture?.electiveGroup ?? '', lecture?.mergeGroup ?? '')
  } else if (lecture?.electiveGroup) {
    base.push(lecture.electiveGroup)
  }
  return base.join('|')
}

function groupByKey(lectures) {
  const map = new Map()
  for (const lecture of lectures ?? []) {
    if (!lecture || typeof lecture !== 'object') continue
    const key = lectureIdentity(lecture)
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(lecture)
  }
  return map
}

function diffDay(publishedLectures, draftLectures) {
  const publishedByKey = groupByKey(publishedLectures)
  const draftByKey = groupByKey(draftLectures)
  const keys = new Set([...publishedByKey.keys(), ...draftByKey.keys()])
  const added = []
  const removed = []
  const modified = []
  for (const key of keys) {
    const before = publishedByKey.get(key) ?? []
    const after = draftByKey.get(key) ?? []
    const paired = Math.min(before.length, after.length)
    for (let index = 0; index < paired; index += 1) {
      if (stableString(before[index]) !== stableString(after[index])) {
        modified.push({
          before: summarizeLecture(before[index]),
          after: summarizeLecture(after[index])
        })
      }
    }
    for (let index = paired; index < before.length; index += 1) {
      removed.push(summarizeLecture(before[index]))
    }
    for (let index = paired; index < after.length; index += 1) {
      added.push(summarizeLecture(after[index]))
    }
  }
  return { added, removed, modified }
}

function describeMetaValue(value) {
  if (value === null || value === undefined) return '—'
  if (Array.isArray(value)) {
    if (value.length === 0) return '(none)'
    return value
      .map((entry) => {
        if (entry && typeof entry === 'object') {
          if (entry.code && entry.name) return `${entry.code} - ${entry.name}`
          return JSON.stringify(entry)
        }
        return String(entry)
      })
      .join(', ')
  }
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function diffMeta(publishedDoc, draftDoc) {
  const pub = publishedDoc ?? {}
  const draft = draftDoc ?? {}
  const fields = new Set()
  for (const key of [...Object.keys(pub), ...Object.keys(draft)]) {
    if (LIFECYCLE_OR_DAYS.has(key)) continue
    fields.add(key)
  }
  const changes = []
  for (const field of [...fields].sort()) {
    const before = pub[field]
    const after = draft[field]
    if (stableString(before) === stableString(after)) continue
    changes.push({
      field,
      before: describeMetaValue(before),
      after: describeMetaValue(after)
    })
  }
  return changes
}

/**
 * Compares two content documents at day/lecture level.
 * publishedDoc/draftDoc may be null (e.g. schedule removed from draft).
 * Returns { unchanged, total, days, meta_changes }.
 */
export function diffScheduleDocs(publishedDoc, draftDoc) {
  const pub = publishedDoc && typeof publishedDoc === 'object' ? publishedDoc : {}
  const draft = draftDoc && typeof draftDoc === 'object' ? draftDoc : {}
  const days = []
  let total = 0
  for (const day of DAY_KEYS) {
    const { added, removed, modified } = diffDay(
      Array.isArray(pub[day]) ? pub[day] : [],
      Array.isArray(draft[day]) ? draft[day] : []
    )
    if (added.length === 0 && removed.length === 0 && modified.length === 0) continue
    total += added.length + removed.length + modified.length
    days.push({ day, label: DAY_LABELS[day], added, removed, modified })
  }
  const meta_changes = diffMeta(pub, draft)
  return {
    unchanged: total === 0 && meta_changes.length === 0,
    total,
    days,
    meta_changes
  }
}
