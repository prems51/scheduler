// check-no-hardcoded-times.js — guard against legacy hardcoded lecture times.
//
// Scans src/ and scripts/ for the old clock strings and for literal 55-minute
// arithmetic. Fails (exit 1) and prints file:line for every violation outside
// the explicit allowlist (migration, schema timing default, seeds, tests).

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const LEGACY_TOKENS = [
  '09:05',
  '09.05',
  '9:05',
  '10:55',
  '10.55',
  '12:45',
  '12.45',
  '13:40',
  '01.40',
  '16:25',
  '17:20'
]

const ARITHMETIC_55 = /(?:\+|\*)\s*55\b/

const SCAN_ROOTS = ['src', 'scripts']
const SCAN_EXTENSIONS = /\.(js|jsx|mjs|cjs|ts|tsx|css|html|sql)$/i

const ALLOWLIST = [
  /^src[\\/]main[\\/]migrations\.js$/,
  /^src[\\/]shared[\\/]timing\.js$/,
  /^scripts[\\/]check-no-hardcoded-times\.js$/,
  /^scripts[\\/]seed-[^\\/]+$/,
  /^scripts[\\/]fixtures[\\/]/,
  /^tests[\\/]/
]

function normalizeRelative(root, file) {
  return relative(root, file).split(sep).join('/')
}

function isAllowlisted(relativePath) {
  return ALLOWLIST.some((pattern) => pattern.test(relativePath))
}

function walk(directory, out = []) {
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.tmp-')) continue
    const full = join(directory, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.isFile() && SCAN_EXTENSIONS.test(entry.name)) out.push(full)
  }
  return out
}

/**
 * Scans one project root (or temp folder with src/ or scripts/).
 * Returns [{ file, line, reason, text }].
 */
export function findViolations(rootDir) {
  const root = resolve(rootDir)
  const violations = []

  for (const scanRoot of SCAN_ROOTS) {
    const folder = join(root, scanRoot)
    let info
    try {
      info = statSync(folder)
    } catch {
      continue
    }
    if (!info.isDirectory()) continue

    for (const file of walk(folder)) {
      const relativePath = normalizeRelative(root, file)
      if (isAllowlisted(relativePath)) continue

      let content
      try {
        content = readFileSync(file, 'utf8')
      } catch {
        continue
      }

      const lines = content.split(/\r?\n/)
      lines.forEach((text, index) => {
        const rawTokens = LEGACY_TOKENS.filter((token) => text.includes(token))
        // "09:05" also contains "9:05"; report only the longest match per line.
        const foundTokens = rawTokens.filter(
          (token) => !rawTokens.some((other) => other !== token && other.includes(token))
        )
        for (const token of foundTokens) {
          violations.push({
            file: relativePath,
            line: index + 1,
            reason: `legacy time string "${token}"`,
            text: text.trim()
          })
        }
        if (ARITHMETIC_55.test(text)) {
          violations.push({
            file: relativePath,
            line: index + 1,
            reason: 'literal 55 used with time arithmetic',
            text: text.trim()
          })
        }
      })
    }
  }

  return violations
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (isMain) {
  const root = process.argv[2]
    ? resolve(process.argv[2])
    : resolve(fileURLToPath(new URL('..', import.meta.url)))
  const violations = findViolations(root)
  if (violations.length) {
    console.error(
      `Hardcoded legacy times found (${violations.length} violation${violations.length === 1 ? '' : 's'}):`
    )
    for (const violation of violations) {
      console.error(
        `${violation.file}:${violation.line}: ${violation.reason} — ${violation.text}`
      )
    }
    process.exit(1)
  }
  console.log('No hardcoded legacy times found.')
}
