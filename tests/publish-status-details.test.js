import { afterEach, describe, expect, it } from 'vitest'
import { buildSectionDoc } from '../desktop-shared/publishPayload.js'
import { buildPublishSnapshot } from '../src/main/identityApi.js'
import { contentHashOf } from '../src/main/publishHash.js'
import {
  getSchedulePayloadPreview,
  getTimetablePublishStatuses
} from '../src/main/publishStatusApi.js'
import { createPublishDb } from './helpers/publish-db.js'

describe('publish status details and payload preview', () => {
  const cleanups = []
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup()
  })

  it('adds validation errors/warnings per schedule and lists all teachers', () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const snapshot = buildPublishSnapshot(db, 1)
    const sectionKey = buildSectionDoc(snapshot, 10).scheduleKey

    db.prepare('UPDATE slots SET venue_id = NULL WHERE id = 100').run()
    let statuses = getTimetablePublishStatuses(db, 1, 'test')
    let section = statuses.statuses.find((entry) => entry.schedule_key === sectionKey)
    expect(section).toMatchObject({
      status: 'not_published',
      blocked: true,
      issue_count: 1,
      revision: 0
    })
    expect(section.errors[0]).toMatchObject({ code: 'missing-venue' })
    expect(section.errors[0].message).toMatch(/venue/i)
    expect(section.warnings).toEqual([])
    expect(section.semester).toBe(5)

    const unusedTeacher = statuses.statuses.find(
      (entry) => entry.kind === 'teacher' && entry.teacher_id === 6
    )
    expect(unusedTeacher).toMatchObject({
      status: 'not_published',
      has_classes: false
    })
    const usedTeacher = statuses.statuses.find(
      (entry) => entry.kind === 'teacher' && entry.teacher_id === 1
    )
    expect(usedTeacher.has_classes).toBe(true)
    expect(usedTeacher.section_ids).toContain(10)

    db.prepare('UPDATE slots SET venue_id = 1 WHERE id = 100').run()
    db.prepare('UPDATE slots SET constraint_override = 1 WHERE id = 100').run()
    statuses = getTimetablePublishStatuses(db, 1, 'test')
    section = statuses.statuses.find((entry) => entry.schedule_key === sectionKey)
    expect(section.blocked).toBe(false)
    expect(section.status).toBe('not_published')
    expect(section.warnings.some((issue) => issue.code === 'constraint-override')).toBe(true)
    expect(section.errors).toEqual([])
    expect(section.issue_count).toBe(section.warnings.length)
    const teacher = statuses.statuses.find(
      (entry) => entry.kind === 'teacher' && entry.teacher_id === 1
    )
    expect(teacher.warnings.some((issue) => issue.code === 'constraint-override')).toBe(true)
  })

  it('previews the current draft payload and reports removed schedules', () => {
    const { db } = createPublishDb()
    cleanups.push(() => db.close())
    const snapshot = buildPublishSnapshot(db, 1)
    const content = buildSectionDoc(snapshot, 10)
    const key = content.scheduleKey

    const preview = getSchedulePayloadPreview(db, 1, 'section', key)
    expect(preview).toMatchObject({
      kind: 'section',
      schedule_key: key,
      found: true,
      content_hash: contentHashOf(content)
    })
    expect(preview.payload).toEqual(content)
    expect(preview.payload).not.toHaveProperty('isPublished')

    const teacherPreview = getSchedulePayloadPreview(db, 1, 'teacher', 'XYZ|ROS|2026-2027|ODD')
    expect(teacherPreview.found).toBe(true)
    expect(teacherPreview.payload.scheduleKey).toBe('XYZ|ROS|2026-2027|ODD')
    expect(teacherPreview.content_hash).toBe(contentHashOf(teacherPreview.payload))

    db.prepare('DELETE FROM sections WHERE id = 10').run()
    expect(getSchedulePayloadPreview(db, 1, 'section', key)).toMatchObject({
      found: false,
      payload: null,
      content_hash: null
    })
  })
})
