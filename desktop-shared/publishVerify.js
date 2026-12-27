// publishVerify.js — pure classification of drift between the local
// publications table and the server documents for one timetable/environment.

export const DRIFT_ISSUES = Object.freeze({
  missing_on_server: {
    label: 'Missing on server',
    tone: 'danger',
    description: 'Local records say this schedule is published, but the server has no document.'
  },
  hash_mismatch: {
    label: 'Different content',
    tone: 'warning',
    description: 'The server content hash differs from the local published hash.'
  },
  revision_mismatch: {
    label: 'Different revision',
    tone: 'warning',
    description: 'The server revision differs from the local revision.'
  },
  state_mismatch: {
    label: 'Different published state',
    tone: 'warning',
    description: 'The server and the local records disagree about published or withdrawn.'
  },
  untracked_on_server: {
    label: 'Published on server, not tracked here',
    tone: 'warning',
    description: 'The server has a published document for a draft schedule, but local records do not track it.'
  },
  unknown_on_server: {
    label: 'Unknown server document',
    tone: 'danger',
    description: 'The server has a document for this college and year that this timetable does not know.'
  }
})

export const DRIFT_FIX_LABELS = Object.freeze({
  republish: 'Republish draft to server',
  adopt_server: 'Use server version in local records',
  unpublish_remote: 'Unpublish on server',
  forget_local: 'Clear local published record'
})

/** True when a schedule key belongs to the given college code and academic year. */
export function keyBelongsToCollegeYear(kind, scheduleKey, collegeCode, academicYear) {
  const college = String(collegeCode ?? '').trim().toUpperCase()
  const year = String(academicYear ?? '').trim()
  if (!college || !year) return false
  const parts = String(scheduleKey ?? '').split('|')
  if (kind === 'section') {
    return parts.length === 6 && parts[0] === college && parts[5] === year
  }
  if (kind === 'teacher') {
    // COLLEGE|TEACHERCODE|ACADEMICYEAR|SEMESTERTYPE
    return parts.length === 4 && parts[0] === college && parts[2] === year
  }
  return false
}

function fix(action) {
  return { action, label: DRIFT_FIX_LABELS[action] }
}

function localSummary(row) {
  if (!row) return null
  return {
    status: row.status ?? null,
    revision: Number(row.revision ?? 0),
    content_hash: row.content_hash ?? null,
    published_at: row.published_at ?? null
  }
}

function serverSummary(meta) {
  if (!meta) return null
  return {
    isPublished: Boolean(meta.isPublished),
    revision: Number(meta.revision ?? 0),
    contentHash: meta.contentHash ?? null,
    publishedAt: meta.publishedAt ?? null
  }
}

function mapByKey(rows, kindOf) {
  const map = new Map()
  for (const row of rows ?? []) {
    const kind = row.kind ?? kindOf
    if (!row?.schedule_key) continue
    map.set(`${kind}:${row.schedule_key}`, row)
  }
  return map
}

function mapServerMeta(server) {
  const map = new Map()
  for (const kind of ['section', 'teacher']) {
    for (const doc of server?.[kind] ?? []) {
      if (!doc?.scheduleKey) continue
      map.set(`${kind}:${doc.scheduleKey}`, doc)
    }
  }
  return map
}

/**
 * Compares local publication rows, draft schedule keys and server metadata.
 *
 * @param {object} input
 * @param {Array} input.localRows publications rows for one timetable+environment
 * @param {Array<{kind:string,scheduleKey:string}>} input.draftKeys buildable draft schedule keys
 * @param {{section: Array, teacher: Array}} input.server listKeys() output per kind
 * @param {string} input.collegeCode
 * @param {string} input.academicYear
 * @param {Map<string,string>|object} [input.labels] optional schedule key -> label
 */
export function classifyServerDrift({
  localRows = [],
  draftKeys = [],
  server = {},
  collegeCode = '',
  academicYear = '',
  labels = null
} = {}) {
  const localByKey = mapByKey(localRows)
  const serverByKey = mapServerMeta(server)
  const draftByKey = new Map(
    (draftKeys ?? [])
      .filter((entry) => entry?.scheduleKey)
      .map((entry) => [`${entry.kind}:${entry.scheduleKey}`, entry])
  )
  const labelOf = (kind, key) => {
    if (!labels) return null
    if (labels instanceof Map) return labels.get(key) ?? null
    return labels[key] ?? null
  }

  const allKeys = new Set([
    ...localByKey.keys(),
    ...draftByKey.keys(),
    ...serverByKey.keys()
  ])

  const entries = []
  const counts = {
    missing_on_server: 0,
    hash_mismatch: 0,
    revision_mismatch: 0,
    state_mismatch: 0,
    untracked_on_server: 0,
    unknown_on_server: 0
  }

  const push = (kind, scheduleKey, issue, { local, serverDoc, inDraft, fixes }) => {
    counts[issue] += 1
    entries.push({
      kind,
      schedule_key: scheduleKey,
      label: labelOf(kind, scheduleKey) ?? scheduleKey,
      issue,
      issue_label: DRIFT_ISSUES[issue].label,
      issue_description: DRIFT_ISSUES[issue].description,
      tone: DRIFT_ISSUES[issue].tone,
      in_draft: Boolean(inDraft),
      local: localSummary(local),
      server: serverSummary(serverDoc),
      fixes
    })
  }

  for (const composite of allKeys) {
    const separator = composite.indexOf(':')
    const kind = composite.slice(0, separator)
    const scheduleKey = composite.slice(separator + 1)
    const local = localByKey.get(composite) ?? null
    const serverDoc = serverByKey.get(composite) ?? null
    const inDraft = draftByKey.has(composite)

    const localTracked = Boolean(local && (Number(local.revision ?? 0) > 0 || local.content_hash))
    const localPublished = Boolean(
      local && local.status === 'published' && local.content_hash
    )

    // Untracked server documents: only report those of this college/year.
    if (!local && !inDraft) {
      if (
        serverDoc &&
        keyBelongsToCollegeYear(kind, scheduleKey, collegeCode, academicYear)
      ) {
        if (serverDoc.isPublished) {
          push(kind, scheduleKey, 'unknown_on_server', {
            local,
            serverDoc,
            inDraft,
            fixes: [fix('unpublish_remote')]
          })
        }
      }
      continue
    }

    if (localPublished) {
      if (!serverDoc) {
        push(kind, scheduleKey, 'missing_on_server', {
          local,
          serverDoc,
          inDraft,
          fixes: inDraft
            ? [fix('republish'), fix('forget_local')]
            : [fix('forget_local')]
        })
        continue
      }
      if (!serverDoc.isPublished) {
        push(kind, scheduleKey, 'state_mismatch', {
          local,
          serverDoc,
          inDraft,
          fixes: inDraft
            ? [fix('republish'), fix('adopt_server')]
            : [fix('adopt_server'), fix('unpublish_remote')]
        })
        continue
      }
      if ((serverDoc.contentHash ?? null) !== (local.content_hash ?? null)) {
        push(kind, scheduleKey, 'hash_mismatch', {
          local,
          serverDoc,
          inDraft,
          fixes: inDraft
            ? [fix('republish'), fix('adopt_server')]
            : [fix('adopt_server')]
        })
        continue
      }
      if (Number(serverDoc.revision ?? 0) !== Number(local.revision ?? 0)) {
        push(kind, scheduleKey, 'revision_mismatch', {
          local,
          serverDoc,
          inDraft,
          fixes: [fix('adopt_server')]
        })
      }
      continue
    }

    if (localTracked) {
      // Local row is withdrawn (unpublished) or failed after an earlier push.
      if (!serverDoc) continue
      if (serverDoc.isPublished) {
        push(kind, scheduleKey, 'state_mismatch', {
          local,
          serverDoc,
          inDraft,
          fixes: [fix('adopt_server'), fix('unpublish_remote')]
        })
        continue
      }
      if ((serverDoc.contentHash ?? null) !== (local.content_hash ?? null)) {
        push(kind, scheduleKey, 'hash_mismatch', {
          local,
          serverDoc,
          inDraft,
          fixes: [fix('adopt_server')]
        })
        continue
      }
      if (Number(serverDoc.revision ?? 0) !== Number(local.revision ?? 0)) {
        push(kind, scheduleKey, 'revision_mismatch', {
          local,
          serverDoc,
          inDraft,
          fixes: [fix('adopt_server')]
        })
        continue
      }
      continue
    }

    // No tracked local row (never published or only a failed attempt).
    if (serverDoc && serverDoc.isPublished) {
      if (inDraft) {
        push(kind, scheduleKey, 'untracked_on_server', {
          local,
          serverDoc,
          inDraft,
          fixes: [fix('adopt_server'), fix('unpublish_remote')]
        })
      } else if (
        keyBelongsToCollegeYear(kind, scheduleKey, collegeCode, academicYear)
      ) {
        push(kind, scheduleKey, 'unknown_on_server', {
          local,
          serverDoc,
          inDraft,
          fixes: [fix('unpublish_remote')]
        })
      }
    }
  }

  entries.sort((left, right) => {
    const rank = (entry) => (entry.kind === 'section' ? 0 : 1)
    if (rank(left) !== rank(right)) return rank(left) - rank(right)
    return String(left.schedule_key).localeCompare(String(right.schedule_key))
  })

  const driftCount = entries.length
  return {
    checked: allKeys.size,
    drift_count: driftCount,
    counts,
    entries
  }
}
