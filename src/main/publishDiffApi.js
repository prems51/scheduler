// publishDiffApi.js — "What changed" against the published server version.

import { buildSectionDoc, buildTeacherDoc } from '../../desktop-shared/publishPayload.js'
import { diffScheduleDocs } from '../../desktop-shared/publishDiff.js'
import { buildPublishSnapshot } from './identityApi.js'
import { contentHashOf } from './publishHash.js'
import { classifyPublishError } from './publishErrors.js'
import { fail, requireId, UserError } from './validators.js'

const ENVIRONMENTS = ['test', 'production']

function resolveEnvironment(value) {
  if (value === undefined || value === null || value === '') return 'test'
  const environment = String(value).trim().toLowerCase()
  if (!ENVIRONMENTS.includes(environment)) {
    fail('Environment must be "test" or "production".')
  }
  return environment
}

function resolveKind(value) {
  const kind = String(value ?? '').trim()
  if (kind !== 'section' && kind !== 'teacher') {
    fail('Publish kind must be "section" or "teacher".')
  }
  return kind
}

function buildDraftDoc(snapshot, kind, id) {
  return kind === 'section'
    ? buildSectionDoc(snapshot, id)
    : buildTeacherDoc(snapshot, id)
}

function findDraftByKey(snapshot, kind, scheduleKey) {
  const rows = kind === 'section' ? snapshot.sections : snapshot.teachers
  for (const row of rows ?? []) {
    try {
      const content = buildDraftDoc(snapshot, kind, row.id)
      if (content.scheduleKey === scheduleKey) {
        return {
          doc: content,
          label:
            kind === 'section'
              ? `Sem ${row.semester}-${row.name}`
              : `${row.code} - ${row.name}`
        }
      }
    } catch {
      // skip unbuildable draft rows
    }
  }
  return null
}

/**
 * publish:diff — compare the current draft with the published server document
 * at day/lecture level.
 */
export async function getScheduleDiff(
  db,
  store,
  timetableId,
  kindValue,
  scheduleKeyValue,
  environmentValue
) {
  const id = requireId(timetableId, 'Timetable')
  const kind = resolveKind(kindValue)
  const scheduleKey = String(scheduleKeyValue ?? '').trim()
  if (!scheduleKey) fail('Schedule key is required.')
  const environment = resolveEnvironment(environmentValue)
  const snapshot = buildPublishSnapshot(db, id)

  const publication = db
    .prepare('SELECT * FROM publications WHERE environment = ? AND schedule_key = ?')
    .get(environment, scheduleKey)
  if (!publication || (Number(publication.revision ?? 0) === 0 && !publication.content_hash)) {
    return {
      kind,
      schedule_key: scheduleKey,
      environment,
      available: false,
      reason: 'not_published',
      message: 'This schedule has not been published yet. Publish it to compare changes.'
    }
  }

  const draftEntry = findDraftByKey(snapshot, kind, scheduleKey)
  const draftDoc = draftEntry?.doc ?? null

  let publishedDoc
  try {
    publishedDoc =
      typeof store.getDocument === 'function'
        ? await store.getDocument(kind, scheduleKey)
        : null
  } catch (error) {
    throw new UserError(classifyPublishError(error))
  }

  if (!publishedDoc) {
    return {
      kind,
      schedule_key: scheduleKey,
      label: draftEntry?.label ?? scheduleKey,
      environment,
      available: false,
      reason: 'missing_on_server',
      message:
        'The published version was not found on the server. Run Verify with server to repair the records.'
    }
  }

  const diff = diffScheduleDocs(publishedDoc, draftDoc)
  return {
    kind,
    schedule_key: scheduleKey,
    label: draftEntry?.label ?? scheduleKey,
    environment,
    available: true,
    draft_exists: Boolean(draftDoc),
    unchanged: diff.unchanged,
    total: diff.total,
    days: diff.days,
    meta_changes: diff.meta_changes,
    draft_hash: draftDoc ? contentHashOf(draftDoc) : null,
    published_meta: {
      revision: Number(publishedDoc.revision ?? 0),
      isPublished: Boolean(publishedDoc.isPublished),
      published_at: publishedDoc.publishedAt ?? null,
      content_hash: publishedDoc.contentHash ?? publication.content_hash ?? null
    },
    local_meta: {
      revision: Number(publication.revision ?? 0),
      status: publication.status,
      content_hash: publication.content_hash ?? null
    }
  }
}
