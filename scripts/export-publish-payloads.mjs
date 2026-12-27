// scripts/export-publish-payloads.mjs — dry run for the Publish feature.
//
// Builds the section and teacher payloads of ONE timetable from the real
// SQLite database, validates them against publish-contract/*.schema.json and
// writes them as pretty JSON files. It does NOT touch MongoDB and does NOT
// write to the database (the database is opened read-only).
//
// Usage:
//   node scripts/export-publish-payloads.mjs
//   node scripts/export-publish-payloads.mjs --timetable 1 --out publish-preview
//   node scripts/export-publish-payloads.mjs --db "C:/path/timetable.db"
//
// Defaults: the Windows user-data database (%APPDATA%/Timetable Manager/
// timetable.db) and the folder .tmp-publish-payloads in the project root.

import Ajv from 'ajv'
import Database from 'better-sqlite3'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { validatePublishReadiness } from '../desktop-shared/publishValidation.js'
import { buildPublishSnapshot } from '../src/main/identityApi.js'
import { buildTimetablePayloads } from '../src/main/publishPayloads.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_OUT = '.tmp-publish-payloads'

function usage() {
  console.log(`Usage: node scripts/export-publish-payloads.mjs [options]

Options:
  --db <path>          SQLite database file (default: the app user-data timetable.db)
  --timetable <id>     Timetable id (default: the only/first timetable)
  --out <folder>       Output folder (default: ${DEFAULT_OUT})
  --help               Show this help
`)
}

function defaultDbPath() {
  const appFolder = 'Timetable Manager'
  if (process.platform === 'win32' && process.env.APPDATA) {
    return join(process.env.APPDATA, appFolder, 'timetable.db')
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', appFolder, 'timetable.db')
  }
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(base, appFolder, 'timetable.db')
}

function parseArgs(argv) {
  const options = { db: null, timetable: null, out: DEFAULT_OUT, help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      options.help = true
      continue
    }
    if (arg === '--db' || arg === '--timetable' || arg === '--out') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`Missing value for ${arg}.`)
      }
      index += 1
      if (arg === '--db') options.db = value
      else if (arg === '--timetable') options.timetable = value
      else options.out = value
      continue
    }
    throw new Error(`Unknown option "${arg}". Run with --help for usage.`)
  }
  return options
}

function fileNameFor(kind, scheduleKey) {
  const safe = String(scheduleKey)
    .replace(/\|/g, '_')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
  return `${kind}-${safe}.json`
}

function loadValidators() {
  const contractFolder = join(ROOT, 'publish-contract')
  const ajv = new Ajv({ allErrors: true, strict: false })
  const sectionSchema = JSON.parse(
    readFileSync(join(contractFolder, 'section.schema.json'), 'utf8')
  )
  const teacherSchema = JSON.parse(
    readFileSync(join(contractFolder, 'teacher.schema.json'), 'utf8')
  )
  return {
    section: ajv.compile(sectionSchema),
    teacher: ajv.compile(teacherSchema)
  }
}

function schemaErrors(validate, document) {
  if (validate(document)) return []
  return (validate.errors ?? []).map((error) => {
    const path = error.instancePath || '/'
    return `${path} ${error.message ?? 'is invalid'}`.trim()
  })
}

function selectTimetable(db, requested) {
  const timetables = db.prepare('SELECT id, title FROM timetables ORDER BY id').all()
  if (!timetables.length) throw new Error('The database has no timetables.')

  if (requested !== null) {
    const id = Number(requested)
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error('--timetable must be a positive whole number.')
    }
    const found = timetables.find((row) => Number(row.id) === id)
    if (!found) {
      const list = timetables.map((row) => `#${row.id} "${row.title}"`).join(', ')
      throw new Error(`Timetable #${id} was not found. Available: ${list}`)
    }
    return found
  }

  const chosen = timetables[0]
  if (timetables.length > 1) {
    console.log(`The database has ${timetables.length} timetables:`)
    for (const row of timetables) console.log(`  #${row.id}  ${row.title}`)
    console.log(
      `Using #${chosen.id} "${chosen.title}". Pass --timetable <id> to preview another one.`
    )
  }
  return chosen
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    usage()
    return
  }

  const dbPath = options.db ? resolve(process.cwd(), options.db) : defaultDbPath()
  if (!existsSync(dbPath)) {
    throw new Error(
      `Database file not found: ${dbPath}\nOpen the app once, or pass --db <path> to your timetable.db.`
    )
  }

  const db = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    const version = Number(db.pragma('user_version', { simple: true })) || 0
    if (version < 5) {
      throw new Error(
        `Database schema is v${version}; open the app once to migrate to v5 before exporting payloads.`
      )
    }

    const timetable = selectTimetable(db, options.timetable)
    console.log(`Timetable: #${timetable.id} "${timetable.title}"`)
    console.log(`Database:  ${dbPath} (read-only)`)

    const snapshot = buildPublishSnapshot(db, timetable.id)
    const issues = validatePublishReadiness(snapshot)
    const warnings = issues.filter((issue) => issue.level === 'warning')
    const errors = issues.filter((issue) => issue.level === 'error')

    for (const issue of warnings) console.log(`  warning: ${issue.message}`)
    if (errors.length) {
      console.error(`Publish readiness has ${errors.length} error(s):`)
      for (const issue of errors) console.error(`  error: ${issue.message}`)
      process.exitCode = 1
      return
    }

    // Dry run: same content hash that a real publish would compute. The
    // lifecycle values are a preview (revision 1, currently published).
    const metadata = {
      isPublished: true,
      revision: 1,
      publishedAt: new Date().toISOString()
    }
    const payloads = buildTimetablePayloads(snapshot, metadata)
    const validators = loadValidators()
    const invalid = []

    for (const entry of payloads.sections) {
      for (const problem of schemaErrors(validators.section, entry.doc)) {
        invalid.push(`section ${entry.doc.scheduleKey}: ${problem}`)
      }
    }
    for (const entry of payloads.teachers) {
      for (const problem of schemaErrors(validators.teacher, entry.doc)) {
        invalid.push(`teacher ${entry.doc.scheduleKey}: ${problem}`)
      }
    }
    if (invalid.length) {
      console.error('Built payloads do not match publish-contract schemas:')
      for (const problem of invalid) console.error(`  ${problem}`)
      process.exitCode = 1
      return
    }

    const outDir = resolve(process.cwd(), options.out)
    mkdirSync(outDir, { recursive: true })
    const written = []
    for (const entry of payloads.sections) {
      const file = join(outDir, fileNameFor('section', entry.doc.scheduleKey))
      writeFileSync(file, `${JSON.stringify(entry.doc, null, 2)}\n`, 'utf8')
      written.push(file)
    }
    for (const entry of payloads.teachers) {
      const file = join(outDir, fileNameFor('teacher', entry.doc.scheduleKey))
      writeFileSync(file, `${JSON.stringify(entry.doc, null, 2)}\n`, 'utf8')
      written.push(file)
    }

    console.log(
      `Wrote ${payloads.sections.length} section + ${payloads.teachers.length} teacher payload(s) to ${outDir}`
    )
    for (const file of written) console.log(`  ${file}`)
  } finally {
    db.close()
  }
}

try {
  main()
} catch (error) {
  console.error(error && error.message ? error.message : String(error))
  process.exitCode = 1
}
