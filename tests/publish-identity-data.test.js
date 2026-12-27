import { afterEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import timetableCore from '../timetable-core.js'
import { timetablesSave, timetablesDelete, timetablesGet } from '../src/main/timetableApi.js'
import { sectionsSave, sectionsList } from '../src/main/sectionsApi.js'
import {
  deleteCollegeSettings,
  getCollegeSettings,
  identityOptions,
  identityStatus,
  saveCollegeSettings,
  setAllSectionsCourseBranch,
  validatePublish,
  hygieneReport
} from '../src/main/identityApi.js'

const here = dirname(fileURLToPath(import.meta.url))
const schemaSql = readFileSync(join(here, '..', 'schema.sql'), 'utf8')

function freshDb() {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  db.exec(schemaSql)
  return db
}

function insertPublication(
  db,
  {
    timetableId,
    kind = 'section',
    environment = 'test',
    key,
    sectionId = null,
    teacherId = null,
    status = 'draft'
  }
) {
  return Number(
    db
      .prepare(
        `INSERT INTO publications
           (timetable_id, kind, environment, schedule_key, section_id, teacher_id, status)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(timetableId, kind, environment, key, sectionId, teacherId, status).lastInsertRowid
  )
}

function setup() {
  const db = freshDb()
  saveCollegeSettings(db, {
    college_code: ' mit ',
    college_name: 'Moradabad   Institute of Technology'
  })
  const timetable = timetablesSave(db, {
    title: 'Student Timetable 2026-2027 (Odd Semester)',
    effective_from: '2026-07-14',
    academic_year: '2026-2027',
    semester_type: 'ODD'
  })
  const sectionA = sectionsSave(db, {
    timetable_id: timetable.id,
    semester: 5,
    name: 'A',
    course: 'b.tech',
    branch: 'cse'
  })
  const sectionB = sectionsSave(db, {
    timetable_id: timetable.id,
    semester: 5,
    name: 'B',
    course: 'B.TECH',
    branch: 'CSE'
  })
  return { db, timetable, sectionA, sectionB }
}

describe('publish identity data layer and locks', () => {
  const cleanups = []
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup()
  })

  it('stores college settings normalized and rejects "|"', () => {
    const { db } = setup()
    cleanups.push(() => db.close())
    expect(getCollegeSettings(db)).toMatchObject({
      college_code: 'MIT',
      college_name: 'Moradabad Institute of Technology',
      locked: false
    })
    expect(() =>
      saveCollegeSettings(db, { college_code: 'MI|T', college_name: 'X' })
    ).toThrow(/\|/)
    expect(
      timetablesGet(db, 1).academic_year
    ).toBe('2026-2027')
  })

  it('normalizes course/branch, rejects "|" and fills identity status', () => {
    const { db, timetable, sectionA } = setup()
    cleanups.push(() => db.close())
    expect(sectionA).toMatchObject({ course: 'B.TECH', branch: 'CSE' })
    expect(identityStatus(db, timetable.id)).toEqual([])
    expect(identityOptions(db)).toEqual({ courses: ['B.TECH'], branches: ['CSE'] })
    expect(() =>
      sectionsSave(db, {
        timetable_id: timetable.id,
        semester: 5,
        name: 'C',
        course: 'B|TECH'
      })
    ).toThrow(/\|/)

    const other = timetablesSave(db, { title: 'Second' })
    const empty = sectionsSave(db, {
      timetable_id: other.id,
      semester: 3,
      name: 'A'
    })
    expect(empty.course).toBeNull()
    const missing = identityStatus(db, other.id)
    expect(missing.map((entry) => entry.field)).toEqual(
      expect.arrayContaining(['academic_year', 'course', 'branch'])
    )
  })

  it('blocks lockable updates after a published row, allows failed/draft and same-value updates', () => {
    const { db, timetable, sectionA, sectionB } = setup()
    cleanups.push(() => db.close())
    expect(() =>
      db.prepare('UPDATE sections SET course = ? WHERE id = ?').run('M.TECH', sectionA.id)
    ).not.toThrow()
    expect(() =>
      db.prepare('UPDATE sections SET course = ? WHERE id = ?').run('B.TECH', sectionA.id)
    ).not.toThrow()

    // A failed or draft publication does not lock identity.
    insertPublication(db, {
      timetableId: timetable.id,
      key: 'MIT|B.TECH|CSE|5|A|2026-2027',
      sectionId: sectionA.id,
      status: 'failed'
    })
    expect(() =>
      db.prepare('UPDATE sections SET branch = ? WHERE id = ?').run('ECE', sectionA.id)
    ).not.toThrow()
    expect(() =>
      db.prepare('UPDATE sections SET branch = ? WHERE id = ?').run('CSE', sectionA.id)
    ).not.toThrow()
    expect(() =>
      db.prepare('UPDATE timetables SET academic_year = ? WHERE id = ?').run('2027-2028', timetable.id)
    ).not.toThrow()
    expect(() =>
      db.prepare("UPDATE app_settings SET value = 'XYZ' WHERE key = 'college_code'").run()
    ).not.toThrow()

    // A test-environment publication never locks identity either.
    insertPublication(db, {
      timetableId: timetable.id,
      environment: 'test',
      key: 'MIT|B.TECH|CSE|5|B|2026-2027',
      sectionId: sectionB.id,
      status: 'published'
    })
    expect(() =>
      db.prepare('UPDATE sections SET branch = ? WHERE id = ?').run('ECE', sectionA.id)
    ).not.toThrow()
    expect(() =>
      db.prepare('UPDATE sections SET branch = ? WHERE id = ?').run('CSE', sectionA.id)
    ).not.toThrow()
    expect(() =>
      db.prepare('UPDATE timetables SET academic_year = ? WHERE id = ?').run('2027-2028', timetable.id)
    ).not.toThrow()
    db.prepare("UPDATE timetables SET academic_year = '2027-2028' WHERE id = ?").run(timetable.id)
    expect(() =>
      db.prepare("UPDATE app_settings SET value = 'XYZ' WHERE key = 'college_code'").run()
    ).not.toThrow()
    db.prepare("UPDATE app_settings SET value = 'XYZ' WHERE key = 'college_code'").run()

    // Only a PRODUCTION publication locks identity.
    insertPublication(db, {
      timetableId: timetable.id,
      environment: 'production',
      key: 'MIT|B.TECH|CSE|5|B|2026-2027',
      sectionId: sectionB.id,
      status: 'published'
    })

    expect(() =>
      db.prepare('UPDATE sections SET course = ? WHERE id = ?').run('OTHER', sectionA.id)
    ).toThrow(/locked/i)
    expect(() =>
      db.prepare('UPDATE sections SET name = ? WHERE id = ?').run('Z', sectionA.id)
    ).toThrow(/locked/i)
    expect(() =>
      db.prepare('UPDATE sections SET semester = 6 WHERE id = ?').run(sectionA.id)
    ).toThrow(/locked/i)
    expect(() =>
      db.prepare('UPDATE timetables SET academic_year = ? WHERE id = ?').run('2028-2029', timetable.id)
    ).toThrow(/locked/i)
    expect(() =>
      db.prepare("UPDATE app_settings SET value = 'ABC' WHERE key = 'college_code'").run()
    ).toThrow(/locked/i)

    // Same-value updates are allowed (triggers use IS NOT).
    expect(() =>
      db
        .prepare('UPDATE sections SET course = ?, branch = ?, name = ?, semester = ? WHERE id = ?')
        .run('B.TECH', 'CSE', 'A', 5, sectionA.id)
    ).not.toThrow()
    expect(() =>
      db.prepare('UPDATE timetables SET academic_year = ? WHERE id = ?').run('2027-2028', timetable.id)
    ).not.toThrow()
    expect(() =>
      db.prepare("UPDATE app_settings SET value = 'XYZ' WHERE key = 'college_code'").run()
    ).not.toThrow()

    // Data-layer messages are readable and bulk update names the locked sections.
    expect(() => timetablesSave(db, { id: timetable.id, title: 'Rename', academic_year: '2029-2030' })).toThrow(
      /published/i
    )
    expect(() =>
      sectionsSave(db, {
        id: sectionA.id,
        timetable_id: timetable.id,
        semester: 5,
        name: 'A',
        course: 'OTHER',
        branch: 'CSE'
      })
    ).toThrow(/locked/i)
    expect(() =>
      setAllSectionsCourseBranch(db, timetable.id, { course: 'B.TECH', branch: 'ECE' })
    ).toThrow(/Sem 5-A, Sem 5-B/)
    expect(() =>
      saveCollegeSettings(db, { college_code: 'NEW', college_name: 'X' })
    ).toThrow(/published/i)
  })

  it('marks identity_locked only for a production published row, and clears it after unpublish', () => {
    const { db, timetable, sectionA } = setup()
    cleanups.push(() => db.close())
    const pubId = insertPublication(db, {
      timetableId: timetable.id,
      environment: 'test',
      key: 'MIT|B.TECH|CSE|5|A|2026-2027',
      status: 'published'
    })

    // A test publication must not lock the edit dialog.
    expect(timetablesGet(db, timetable.id).identity_locked).toBe(0)
    expect(sectionsList(db, timetable.id)[0].identity_locked).toBe(0)

    db.prepare("UPDATE publications SET environment = 'production' WHERE id = ?").run(pubId)
    expect(timetablesGet(db, timetable.id).identity_locked).toBe(1)
    expect(sectionsList(db, timetable.id)[0].identity_locked).toBe(1)

    // Unpublishing the production row must unlock the edit dialog.
    db.prepare("UPDATE publications SET status = 'draft' WHERE id = ?").run(pubId)
    expect(timetablesGet(db, timetable.id).identity_locked).toBe(0)
    expect(sectionsList(db, timetable.id)[0].identity_locked).toBe(0)
    expect(
      () =>
        timetablesSave(db, {
          id: timetable.id,
          title: 'Student Timetable 2026-2027 (Even Semester)',
          academic_year: '2027-2028',
          semester_type: 'EVEN'
        }),
      'year and semester type edit must work after unpublish'
    ).not.toThrow()
    expect(
      sectionsSave(db, {
        id: sectionA.id,
        timetable_id: timetable.id,
        semester: 5,
        name: 'A',
        course: 'B.TECH',
        branch: 'CSE'
      })
    ).toBeTruthy()
  })

  it('allows deleting sections and teachers when published, and keeps the publication row', () => {
    const { db, timetable, sectionB } = setup()
    cleanups.push(() => db.close())
    const teacherId = Number(
      db.prepare("INSERT INTO teachers (code, name) VALUES ('KN', 'Ms. Kanchan')").run().lastInsertRowid
    )
    const sectionPub = insertPublication(db, {
      timetableId: timetable.id,
      kind: 'section',
      environment: 'production',
      key: 'MIT|B.TECH|CSE|5|B|2026-2027',
      sectionId: sectionB.id,
      status: 'published'
    })
    const teacherPub = insertPublication(db, {
      timetableId: timetable.id,
      kind: 'teacher',
      environment: 'production',
      key: 'MIT|KN|2026-2027|ODD',
      teacherId,
      status: 'published'
    })

    expect(() => db.prepare('DELETE FROM sections WHERE id = ?').run(sectionB.id)).not.toThrow()
    expect(() => db.prepare('DELETE FROM teachers WHERE id = ?').run(teacherId)).not.toThrow()

    const sectionRow = db.prepare('SELECT * FROM publications WHERE id = ?').get(sectionPub)
    expect(sectionRow.status).toBe('published')
    expect(sectionRow.section_id).toBeNull()
    const teacherRow = db.prepare('SELECT * FROM publications WHERE id = ?').get(teacherPub)
    expect(teacherRow.status).toBe('published')
    expect(teacherRow.teacher_id).toBeNull()
  })

  it('blocks deleting a timetable with a published publication, sets log empty otherwise', () => {
    const { db, timetable } = setup()
    cleanups.push(() => db.close())
    insertPublication(db, {
      timetableId: timetable.id,
      environment: 'production',
      key: 'MIT|B.TECH|CSE|5|A|2026-2027',
      status: 'published'
    })
    expect(() => timetablesDelete(db, timetable.id)).toThrow(/Unpublish it first/i)
    expect(() => db.prepare('DELETE FROM timetables WHERE id = ?').run(timetable.id)).toThrow(
      /Unpublish it first/i
    )
    expect(db.prepare('SELECT COUNT(*) AS count FROM timetables').get().count).toBe(1)

    const draft = timetablesSave(db, { title: 'Draft timetable' })
    insertPublication(db, {
      timetableId: draft.id,
      key: 'MIT|B.TECH|CSE|5|A|2027-2028',
      status: 'failed'
    })
    expect(timetablesDelete(db, draft.id)).toEqual({ id: draft.id })
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM publications WHERE timetable_id = ?').get(draft.id).count
    ).toBe(0)
  })

  it('duplicateTimetable copies course/branch, not academic_year, publications or logs', () => {
    const { db, timetable, sectionA } = setup()
    cleanups.push(() => db.close())
    insertPublication(db, {
      timetableId: timetable.id,
      environment: 'production',
      key: 'MIT|B.TECH|CSE|5|A|2026-2027',
      sectionId: sectionA.id,
      status: 'published'
    })
    db.prepare("INSERT INTO publish_log (action, schedule_key, result) VALUES ('publish', 'k', 'ok')").run()

    const copy = timetableCore.duplicateTimetable(db, timetable.id, 'Copy 2027-28')
    const copied = db.prepare('SELECT * FROM timetables WHERE id = ?').get(copy.timetable.id)
    expect(copied.academic_year).toBeNull()
    expect(copied.title).toBe('Copy 2027-28')

    const copiedSections = sectionsList(db, copy.timetable.id)
    expect(copiedSections).toHaveLength(2)
    expect(copiedSections.map((section) => [section.semester, section.name, section.course, section.branch])).toEqual([
      [5, 'A', 'B.TECH', 'CSE'],
      [5, 'B', 'B.TECH', 'CSE']
    ])
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM publications WHERE timetable_id = ?').get(copy.timetable.id).count
    ).toBe(0)
    expect(db.prepare('SELECT COUNT(*) AS count FROM publish_log').get().count).toBe(1)
    // The source keeps its publication.
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM publications WHERE timetable_id = ?').get(timetable.id).count
    ).toBe(1)
  })

  it('provides a read-only publish validation report and hygiene report from the DB', () => {
    const { db, timetable, sectionA } = setup()
    cleanups.push(() => db.close())
    db.prepare("INSERT INTO teachers (code, name) VALUES ('KN', 'Ms. Kanchan'), ('kn', 'Duplicate')").run()
    const teacherId = db.prepare("SELECT id FROM teachers WHERE code = 'KN'").get().id
    const subjectId = Number(
      db.prepare("INSERT INTO subjects (code, name) VALUES ('BCS501', 'DBMS')").run().lastInsertRowid
    )
    const venueId = Number(
      db.prepare("INSERT INTO venues (code, kind) VALUES ('B-321', 'classroom')").run().lastInsertRowid
    )
    timetableCore.saveSlot(
      db,
      {
        section_id: sectionA.id,
        day: 1,
        start_period: 1,
        span: 1,
        kind: 'L',
        subject_id: subjectId,
        venue_id: venueId
      },
      [teacherId]
    )
    // Clearing college settings removes both keys.
    const cleared = deleteCollegeSettings(db)
    expect(cleared.college_code).toBeNull()
    expect(cleared.college_name).toBeNull()
    saveCollegeSettings(db, {
      college_code: 'mit',
      college_name: 'Moradabad   Institute of Technology'
    })

    const report = validatePublish(db, timetable.id)
    expect(report.timetable_id).toBe(timetable.id)
    const issueCodes = report.issues.map((issue) => issue.code)
    expect(issueCodes).toContain('teacher-code-collision')
    expect(issueCodes).toContain('empty-section')
    expect(report.issues.every((issue) => issue.level === 'error' || issue.level === 'warning')).toBe(true)

    const hygiene = hygieneReport(db)
    expect(hygiene.some((issue) => issue.kind === 'teacher' && issue.level === 'error')).toBe(true)
  })
})
