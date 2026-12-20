// updater.js — checks GitHub Releases for a newer version with update-electron-app.
// update.electronjs.org serves the latest published release of the public
// repository. Squirrel build artefacts must be attached to that release.
import { updateElectronApp, UpdateSourceType } from 'update-electron-app'
import { logError, logInfo } from './logger'

const REPO = 'prems51/scheduler'

export function startAutoUpdater() {
  try {
    updateElectronApp({
      updateSource: {
        type: UpdateSourceType.ElectronPublicUpdateService,
        repo: REPO
      },
      updateInterval: '1 hour',
      logger: {
        log: (message) => logInfo('updater', String(message)),
        info: (message) => logInfo('updater', String(message)),
        warn: (message) => logInfo('updater', String(message)),
        error: (message) => logError('updater', message)
      }
    })
  } catch (error) {
    logError('updater:start', error)
  }
}
