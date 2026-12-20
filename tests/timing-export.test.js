import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import ExcelJS from 'exceljs'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import timetableCore from '../timetable-core.js'
import seedModule from '../scripts/seed-section-b.js'
import { buildSheetModel } from '../desktop-shared/sheetModel.js'
import { saveWorkbook } from '../src/main/excelWorkbook.js'
import { buildPrintHtml } from '../src/main/print/template.js'

const { seedSectionB } = seedModule
const here = dirname(fileURLToPath(import.meta.url))

let db
let seeded
let tempDir

beforeAll(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  db.exec(readFileSync(join(here, '..', 'schema.sql'), 'utf8'))
  seeded = seedSectionB(db)
  tempDir = mkdtempSync(join(tmpdir(), 'timing-export-'))
})

afterAll(() => {
  db.close()
  rmSync(tempDir, { recursive: true, force: true })
})

function sectionModel() {
  const timetable = db.prepare('SELECT * FROM timetables WHERE id = ?').get(seeded.timetableId)
  const section = db.prepare('SELECT * FROM sections WHERE id = ?').get(seeded.sectionId)
  const teachers = db.prepare('SELECT id, code, name FROM teachers').all()
  return buildSheetModel('section', {
    rows: timetableCore.sectionSlots(db, seeded.sectionId),
    timetable,
    section,
    teachers
  })
}

function setTiming({ startTime, periodMinutes, lunchMinutes, periodCount = 8 }) {
  db.prepare(
    'UPDATE timetables SET start_time = ?, period_minutes = ?, lunch_minutes = ?, period_count = ? WHERE id = ?'
  ).run(startTime, periodMinutes, lunchMinutes, periodCount, seeded.timetableId)
}

describe('exports follow the timetable timing', () => {
  it('Excel header cells contain the default times for the default timing', async () => {
    setTiming({ startTime: '09:05', periodMinutes: 55, lunchMinutes: 55 })
    const filePath = join(tempDir, 'default.xlsx')
    await saveWorkbook([sectionModel()], filePath)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(readFileSync(filePath))
    const ws = wb.worksheets[0]
    expect(ws.getCell(7, 2).value).toBe('P1\n9:05 AM\n10:00 AM')
    expect(ws.getCell(7, 5).value).toBe('P4\n11:50 AM\n12:45 PM')
    expect(ws.getCell(7, 6).value).toBe('12:45 PM\n1:40 PM')
    expect(ws.getCell(7, 10).value).toBe('P8\n4:25 PM\n5:20 PM')
  })

  it('Excel header cells contain the computed times for 09:00 / 60 / 55', async () => {
    setTiming({ startTime: '09:00', periodMinutes: 60, lunchMinutes: 55 })
    const filePath = join(tempDir, 'custom.xlsx')
    await saveWorkbook([sectionModel()], filePath)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(readFileSync(filePath))
    const ws = wb.worksheets[0]
    expect(ws.getCell(7, 2).value).toBe('P1\n9:00 AM\n10:00 AM')
    expect(ws.getCell(7, 5).value).toBe('P4\n12:00 PM\n1:00 PM')
    expect(ws.getCell(7, 6).value).toBe('1:00 PM\n1:55 PM')
    expect(ws.getCell(7, 7).value).toBe('P5\n1:55 PM\n2:55 PM')
    expect(ws.getCell(7, 10).value).toBe('P8\n4:55 PM\n5:55 PM')
  })

  it('PDF template contains the computed header times for 09:00 / 60 / 55', () => {
    setTiming({ startTime: '09:00', periodMinutes: 60, lunchMinutes: 55 })
    const doc = buildPrintHtml([sectionModel()])
    expect(doc).toContain('<th>P1<br><span class="time">9:00–10:00 AM</span></th>')
    expect(doc).toContain('<th>P4<br><span class="time">12:00–1:00 PM</span></th>')
    expect(doc).toContain('<th class="lunch">LUNCH<br><span class="time">1:00–1:55 PM</span></th>')
    expect(doc).toContain('<th>P5<br><span class="time">1:55–2:55 PM</span></th>')
    expect(doc).toContain('<th>P8<br><span class="time">4:55–5:55 PM</span></th>')
    expect(doc).not.toContain('9:05–10:00 AM')
    expect(doc).not.toContain('12:45–1:40 PM')
  })

  it('PDF template keeps the old header times for the default timing', () => {
    setTiming({ startTime: '09:05', periodMinutes: 55, lunchMinutes: 55 })
    const doc = buildPrintHtml([sectionModel()])
    expect(doc).toContain('<th>P1<br><span class="time">9:05–10:00 AM</span></th>')
    expect(doc).toContain('<th class="lunch">LUNCH<br><span class="time">12:45–1:40 PM</span></th>')
    expect(doc).toContain('<th>P8<br><span class="time">4:25–5:20 PM</span></th>')
  })

  it('Excel and PDF exports show only P1-P6 for a 6-period timetable', async () => {
    setTiming({ startTime: '09:00', periodMinutes: 60, lunchMinutes: 55, periodCount: 6 })
    const model = sectionModel()
    expect(model.periodHeader.map((period) => period.label)).toEqual([
      'P1',
      'P2',
      'P3',
      'P4',
      'P5',
      'P6'
    ])

    const filePath = join(tempDir, 'six-periods.xlsx')
    await saveWorkbook([model], filePath)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(readFileSync(filePath))
    const ws = wb.worksheets[0]
    expect(ws.getCell(7, 2).value).toBe('P1\n9:00 AM\n10:00 AM')
    expect(ws.getCell(7, 6).value).toBe('1:00 PM\n1:55 PM')
    expect(ws.getCell(7, 7).value).toBe('P5\n1:55 PM\n2:55 PM')
    expect(ws.getCell(7, 8).value).toBe('P6\n2:55 PM\n3:55 PM')
    expect(ws.pageSetup.printArea).toMatch(/H\d+$/)

    const doc = buildPrintHtml([model])
    expect(doc).toContain('<th>P6<br><span class="time">2:55–3:55 PM</span></th>')
    expect(doc).not.toContain('>P7<')
    expect(doc).not.toContain('>P8<')
    const headCells = /<thead><tr>([\s\S]*?)<\/tr><\/thead>/.exec(doc)[1].match(/<th/g)
    expect(headCells).toHaveLength(8) // DAY + 6 periods + lunch
  })
})
