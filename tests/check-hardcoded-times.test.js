import { afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findViolations } from '../scripts/check-no-hardcoded-times.js'

const here = dirname(fileURLToPath(import.meta.url))
const script = join(here, '..', 'scripts', 'check-no-hardcoded-times.js')

const folders = []
function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'tt-guard-'))
  folders.push(root)
  return root
}

afterEach(() => {
  while (folders.length) rmSync(folders.pop(), { recursive: true, force: true })
})

describe('hardcoded-times guard script', () => {
  it('flags a legacy time string with file and line', () => {
    const root = makeRoot()
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src', 'sample.js'), "const start = '09:05'\nconst ok = true\n")

    const violations = findViolations(root)
    expect(violations).toHaveLength(1)
    expect(violations[0]).toMatchObject({
      file: 'src/sample.js',
      line: 1
    })
    expect(violations[0].reason).toContain('09:05')
  })

  it('flags literal 55 minute arithmetic', () => {
    const root = makeRoot()
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src', 'math.js'), 'const end = start + 55\n')

    const violations = findViolations(root)
    expect(violations).toHaveLength(1)
    expect(violations[0].reason).toMatch(/55/)
  })

  it('allows the timing defaults, migrations and seed scripts', () => {
    const root = makeRoot()
    mkdirSync(join(root, 'src', 'shared'), { recursive: true })
    mkdirSync(join(root, 'src', 'main'), { recursive: true })
    mkdirSync(join(root, 'scripts'), { recursive: true })
    writeFileSync(join(root, 'src', 'shared', 'timing.js'), "export const DEFAULT = '09:05'\n")
    writeFileSync(join(root, 'src', 'main', 'migrations.js'), "const sql = '09:05'\n")
    writeFileSync(join(root, 'scripts', 'seed-demo.js'), "const t = '09:05'\n")

    expect(findViolations(root)).toEqual([])
  })

  it('fails with exit code 1 when run against a temporary file', () => {
    const root = makeRoot()
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src', 'bad.js'), "const t = '12:45'\n")

    const result = spawnSync(process.execPath, [script, root], { encoding: 'utf8' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('src/bad.js:1')
    expect(result.stderr).toContain('12:45')
  })

  it('passes on the real project', () => {
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' })
    expect(result.status, result.stderr).toBe(0)
  })
})
