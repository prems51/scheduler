// squirrelStartup.js — Squirrel.Windows starts the app with a special flag
// during install, update and uninstall. Create or remove the shortcuts, then quit.
import { app } from 'electron'
import { spawnSync } from 'node:child_process'
import { basename, dirname, join } from 'node:path'

const INSTALL_EVENTS = ['--squirrel-install', '--squirrel-updated']
const UNINSTALL_EVENTS = ['--squirrel-uninstall']

export function handleSquirrelStartup() {
  if (process.platform !== 'win32') return false
  const event = process.argv.find((arg) =>
    [...INSTALL_EVENTS, ...UNINSTALL_EVENTS, '--squirrel-obsolete'].includes(arg)
  )
  if (!event) return false

  if (INSTALL_EVENTS.includes(event) || UNINSTALL_EVENTS.includes(event)) {
    const updateExe = join(dirname(process.execPath), '..', 'Update.exe')
    const exeName = basename(process.execPath)
    const args = [
      INSTALL_EVENTS.includes(event) ? '--createShortcut' : '--removeShortcut',
      exeName
    ]
    try {
      spawnSync(updateExe, args, { stdio: 'ignore' })
    } catch (error) {
      console.error('[squirrel] shortcut update failed:', error)
    }
  }

  app.quit()
  return true
}
