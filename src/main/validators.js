// validators.js — small shared input checks for the main process (no Electron).

export class UserError extends Error {
  constructor(message, extra) {
    super(message)
    this.userMessage = message
    this.extra = extra
  }
}

export function fail(message, extra) {
  throw new UserError(message, extra)
}

export function requireText(value, label) {
  const text = String(value ?? '').trim()
  if (!text) fail(`${label} is required.`)
  return text
}

export function requireId(value, label) {
  const id = Number(value)
  if (!Number.isInteger(id) || id <= 0) fail(`${label} is required.`)
  return id
}

export function optionalId(value, label) {
  if (value === null || value === undefined || value === '') return null
  return requireId(value, label)
}

export function optionalText(value) {
  const text = String(value ?? '').trim()
  return text === '' ? null : text
}

export function normalizeTeacherIds(teacherIds) {
  if (teacherIds === null || teacherIds === undefined) return []
  if (!Array.isArray(teacherIds)) fail('Teachers must be sent as a list.')
  return [...new Set(teacherIds.map((id) => requireId(id, 'Teacher')))]
}

export function normalizeSubjectCode(code) {
  return String(code ?? '')
    .replace(/[\s-]/g, '')
    .toUpperCase()
}

export function normalizeSlot(slot) {
  if (!slot || typeof slot !== 'object') fail('Slot data is missing.')

  const kind = String(slot.kind ?? '').trim().toUpperCase()
  if (!['L', 'T', 'P', 'ACTIVITY'].includes(kind)) {
    fail('Slot kind must be L, T, P or ACTIVITY.')
  }

  const day = Number(slot.day)
  if (!Number.isInteger(day) || day < 1 || day > 6) fail('Day must be 1 (Mon) to 6 (Sat).')

  const startPeriod = Number(slot.start_period)
  if (!Number.isInteger(startPeriod) || startPeriod < 1 || startPeriod > 8) {
    fail('Start period must be 1 to 8.')
  }

  const span = Number(slot.span ?? 1)
  if (!Number.isInteger(span) || span < 1 || span > 4) fail('Span must be 1 to 4 periods.')

  const subjectId = optionalId(slot.subject_id, 'Subject')
  const label = optionalText(slot.label)
  if (kind === 'ACTIVITY') {
    if (!label) fail('An activity needs a label, for example "Sports".')
  } else if (!subjectId) {
    fail('Choose a subject for this slot.')
  }

  const batchNo =
    slot.batch_no === null || slot.batch_no === undefined || slot.batch_no === ''
      ? null
      : Number(slot.batch_no)
  if (batchNo !== null && batchNo !== 1 && batchNo !== 2) {
    fail('Batch must be 1 or 2, or empty for the whole section.')
  }
  if (kind === 'ACTIVITY' && batchNo !== null) {
    fail('An activity covers the whole section, so it has no batch.')
  }

  return {
    section_id: requireId(slot.section_id, 'Section'),
    day,
    start_period: startPeriod,
    span,
    kind,
    subject_id: kind === 'ACTIVITY' ? null : subjectId,
    batch_no: batchNo,
    elective_group: optionalText(slot.elective_group),
    venue_id: optionalId(slot.venue_id, 'Venue'),
    label,
    merge_group: optionalText(slot.merge_group),
    merge_with: optionalId(slot.merge_with, 'Merged lecture'),
    detach: Boolean(slot.detach)
  }
}

export function validateSlotRefs(db, slot, teacherIds) {
  if (!db.prepare('SELECT id FROM sections WHERE id = ?').get(slot.section_id)) {
    fail('That section no longer exists.')
  }
  if (slot.subject_id && !db.prepare('SELECT id FROM subjects WHERE id = ?').get(slot.subject_id)) {
    fail('That subject no longer exists.')
  }
  if (slot.venue_id && !db.prepare('SELECT id FROM venues WHERE id = ?').get(slot.venue_id)) {
    fail('That venue no longer exists.')
  }
  for (const teacherId of teacherIds) {
    if (!db.prepare('SELECT id FROM teachers WHERE id = ?').get(teacherId)) {
      fail('One of the selected teachers no longer exists.')
    }
  }
}
