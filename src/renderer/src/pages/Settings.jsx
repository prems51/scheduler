import { useCallback, useEffect, useState } from 'react'
import ConfirmDialog from '../components/ConfirmDialog'
import { useToast } from '../context/ToastContext'

function fileName(path) {
  return String(path ?? '').split(/[\\/]/).pop() || path
}

export default function Settings() {
  const { notify } = useToast()
  const [info, setInfo] = useState(null)
  const [loading, setLoading] = useState(true)
  const [backingUp, setBackingUp] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [restoreTarget, setRestoreTarget] = useState(null)
  const [restoring, setRestoring] = useState(false)
  const [restoreError, setRestoreError] = useState('')
  const [college, setCollege] = useState({ college_code: '', college_name: '', locked: false })
  const [collegeLoaded, setCollegeLoaded] = useState(false)
  const [savingCollege, setSavingCollege] = useState(false)
  const [confirmClearCollege, setConfirmClearCollege] = useState(false)
  const [clearingCollege, setClearingCollege] = useState(false)
  const [collegeError, setCollegeError] = useState('')
  const [publishSettings, setPublishSettings] = useState(null)
  const [publishLoading, setPublishLoading] = useState(true)
  const [profileEnv, setProfileEnv] = useState(null)
  const [connectionString, setConnectionString] = useState('')
  const [publishDatabase, setPublishDatabase] = useState('')
  const [savingPublish, setSavingPublish] = useState(false)
  const [testingPublish, setTestingPublish] = useState(false)
  const [confirmRemoveProfile, setConfirmRemoveProfile] = useState(false)
  const [removingProfile, setRemovingProfile] = useState(false)
  const [removeProfileError, setRemoveProfileError] = useState('')

  const loadCollege = useCallback(async () => {
    try {
      const response = await window.api.settings.getCollege()
      if (response.ok) {
        setCollege({
          college_code: response.data.college_code ?? '',
          college_name: response.data.college_name ?? '',
          locked: Boolean(response.data.locked)
        })
      } else {
        notify('error', 'Could not read college settings', [response.error])
      }
    } catch (error) {
      notify('error', 'Could not read college settings', [error.message])
    } finally {
      setCollegeLoaded(true)
    }
  }, [notify])

  useEffect(() => {
    loadCollege()
  }, [loadCollege])

  const loadPublishSettings = useCallback(async () => {
    try {
      const response = await window.api.publish.getSettings()
      if (response.ok) {
        setPublishSettings(response.data)
        setProfileEnv((previous) => previous ?? response.data.activeEnvironment ?? 'test')
      } else {
        notify('error', 'Could not read publish settings', [response.error])
      }
    } catch (error) {
      notify('error', 'Could not read publish settings', [error.message])
    } finally {
      setPublishLoading(false)
    }
  }, [notify])

  useEffect(() => {
    loadPublishSettings()
  }, [loadPublishSettings])

  useEffect(() => {
    if (!publishSettings || !profileEnv) return
    setPublishDatabase(publishSettings.environments?.[profileEnv]?.database ?? '')
  }, [publishSettings, profileEnv])

  function selectProfileEnvironment(environment) {
    setProfileEnv(environment)
    setConnectionString('')
  }

  async function savePublishProfile() {
    if (!profileEnv) return
    setSavingPublish(true)
    try {
      const response = await window.api.publish.saveProfile({
        environment: profileEnv,
        connectionString: connectionString.trim(),
        database: publishDatabase.trim()
      })
      if (!response.ok) {
        notify('error', 'Could not save publish connection', [response.error])
        return
      }
      setPublishSettings(response.data)
      setConnectionString('')
      notify(
        'success',
        `${profileEnv === 'production' ? 'Production' : 'Test'} publish connection saved`,
        []
      )
    } catch (error) {
      notify('error', 'Could not save publish connection', [error.message])
    } finally {
      setSavingPublish(false)
    }
  }

  async function removePublishProfile() {
    if (!profileEnv) return
    setRemovingProfile(true)
    setRemoveProfileError('')
    try {
      const response = await window.api.publish.removeProfile(profileEnv)
      if (!response.ok) {
        setRemoveProfileError(response.error)
        return
      }
      setPublishSettings(response.data)
      setConnectionString('')
      setPublishDatabase('')
      setConfirmRemoveProfile(false)
      notify(
        'success',
        `${environmentLabel(profileEnv)} publish connection removed`,
        []
      )
    } catch (error) {
      setRemoveProfileError(error.message)
    } finally {
      setRemovingProfile(false)
    }
  }

  async function testPublishConnection() {
    if (!profileEnv) return
    setTestingPublish(true)
    try {
      const response = await window.api.publish.testConnection(profileEnv)
      if (!response.ok) {
        notify('error', 'Publish connection failed', [response.error])
        return
      }
      notify('success', 'Publish connection succeeded', [
        response.data.message ?? `Connected to ${response.data.database}.`
      ])
    } catch (error) {
      notify('error', 'Publish connection failed', [error.message])
    } finally {
      setTestingPublish(false)
    }
  }

  async function makePublishEnvironmentActive(environment) {
    try {
      const response = await window.api.publish.setEnvironment(environment)
      if (!response.ok) {
        notify('error', 'Could not change active publish environment', [response.error])
        return
      }
      setPublishSettings(response.data)
      if (typeof window !== 'undefined' && window.dispatchEvent) {
        window.dispatchEvent(
          new window.CustomEvent('publish-environment-changed', {
            detail: { environment: response.data.activeEnvironment }
          })
        )
      }
      notify(
        'info',
        `Active publish environment: ${response.data.activeEnvironment === 'production' ? 'Production' : 'Test'}`,
        []
      )
    } catch (error) {
      notify('error', 'Could not change active publish environment', [error.message])
    }
  }

  async function saveCollege() {
    setSavingCollege(true)
    try {
      const response = await window.api.settings.saveCollege({
        college_code: college.college_code.trim() || null,
        college_name: college.college_name.trim() || null
      })
      if (!response.ok) {
        notify('error', 'Could not save college settings', [response.error])
        return
      }
      setCollege({
        college_code: response.data.college_code ?? '',
        college_name: response.data.college_name ?? '',
        locked: Boolean(response.data.locked)
      })
      notify('success', 'College settings saved', [])
    } catch (error) {
      notify('error', 'Could not save college settings', [error.message])
    } finally {
      setSavingCollege(false)
    }
  }

  async function clearCollege() {
    setClearingCollege(true)
    setCollegeError('')
    try {
      const response = await window.api.settings.deleteCollege()
      if (!response.ok) {
        setCollegeError(response.error)
        return
      }
      setCollege({
        college_code: response.data.college_code ?? '',
        college_name: response.data.college_name ?? '',
        locked: Boolean(response.data.locked)
      })
      setConfirmClearCollege(false)
      notify('success', 'College settings removed', [])
    } catch (error) {
      setCollegeError(error.message)
    } finally {
      setClearingCollege(false)
    }
  }

  const loadInfo = useCallback(async () => {
    setLoading(true)
    try {
      const response = await window.api.backups.info()
      if (response.ok) setInfo(response.data)
      else notify('error', 'Could not read backup settings', [response.error])
    } catch (error) {
      notify('error', 'Could not read backup settings', [error.message])
    } finally {
      setLoading(false)
    }
  }, [notify])

  useEffect(() => {
    loadInfo()
  }, [loadInfo])

  async function backupNow() {
    setBackingUp(true)
    try {
      const response = await window.api.backups.now()
      if (!response.ok) {
        notify('error', 'Backup failed', [response.error])
        return
      }
      if (response.data.canceled) return
      notify('success', 'Backup saved', [response.data.path])
    } catch (error) {
      notify('error', 'Backup failed', [error.message])
    } finally {
      setBackingUp(false)
    }
  }

  async function chooseRestore() {
    setChoosing(true)
    setRestoreError('')
    try {
      const picked = await window.api.backups.pickRestore()
      if (!picked.ok) {
        notify('error', 'Could not choose a backup', [picked.error])
        return
      }
      if (picked.data.canceled) return

      const inspected = await window.api.backups.inspect(picked.data.path)
      if (!inspected.ok) {
        notify('error', 'That file cannot be restored', [inspected.error])
        return
      }
      setRestoreTarget(inspected.data)
    } catch (error) {
      notify('error', 'Could not read that backup', [error.message])
    } finally {
      setChoosing(false)
    }
  }

  async function confirmRestore() {
    if (!restoreTarget) return
    setRestoring(true)
    setRestoreError('')
    try {
      const response = await window.api.backups.restore(restoreTarget.path)
      if (!response.ok) {
        setRestoreError(response.error)
        return
      }
      setRestoreTarget(null)
      notify('info', 'Backup restored', ['The app will restart in a moment.'])
    } catch (error) {
      setRestoreError(error.message)
    } finally {
      setRestoring(false)
    }
  }

  async function openFolder() {
    try {
      const response = await window.api.backups.openFolder()
      if (!response.ok) notify('error', 'Could not open the backups folder', [response.error])
    } catch (error) {
      notify('error', 'Could not open the backups folder', [error.message])
    }
  }

  const restoredCounts = restoreTarget?.counts
  const activeEnvironment = publishSettings?.activeEnvironment ?? 'test'
  const profileEnvironment = profileEnv ?? activeEnvironment
  const currentProfile = publishSettings?.environments?.[profileEnvironment] ?? {
    configured: false,
    database: null,
    connectionStringMasked: null
  }
  const environmentLabel = (environment) => (environment === 'production' ? 'Production' : 'Test')

  return (
    <div className="settings-page">
      <h1>Settings</h1>
      <p className="muted">
        Backups protect the timetable file if a laptop is lost, a file is damaged, or an experiment
        needs to be undone.
      </p>

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h2>College identity</h2>
            <p className="muted small">
              Used to build publish keys for the mobile app. You can edit or remove the saved values.
            </p>
          </div>
          <div className="settings-actions">
            <button
              type="button"
              className="button button-small"
              onClick={saveCollege}
              disabled={savingCollege || !collegeLoaded || college.locked}
            >
              {savingCollege ? 'Saving…' : 'Save college'}
            </button>
            <button
              type="button"
              className="button button-danger-outline button-small"
              onClick={() => {
                setCollegeError('')
                setConfirmClearCollege(true)
              }}
              disabled={
                clearingCollege ||
                !collegeLoaded ||
                college.locked ||
                (!college.college_code && !college.college_name)
              }
            >
              {clearingCollege ? 'Removing…' : 'Remove college'}
            </button>
          </div>
        </div>
        <p className="settings-note settings-warning">
          Warning: enter the college code and college name carefully. They become part of the
          publish keys for the mobile app. Use the short code only (for example MIT), not the full
          name. Write the name exactly as the college spells it. Check both values before you save.
        </p>
        <div className="form-grid">
          <label className="form-field">
            <span>College code</span>
            <input
              type="text"
              className="input"
              value={college.college_code}
              onChange={(event) =>
                setCollege((previous) => ({ ...previous, college_code: event.target.value }))
              }
              placeholder="MIT"
              spellCheck={false}
              disabled={college.locked}
            />
          </label>
          <label className="form-field">
            <span>College name</span>
            <input
              type="text"
              className="input"
              value={college.college_name}
              onChange={(event) =>
                setCollege((previous) => ({ ...previous, college_name: event.target.value }))
              }
              placeholder="Moradabad Institute of Technology"
              disabled={college.locked}
            />
          </label>
        </div>
        {college.locked && (
          <p className="settings-note">
            College code and name are locked because a timetable is published in production. Unpublish it
            first.
          </p>
        )}
        {collegeError && <p className="form-error">{collegeError}</p>}
      </section>

      {confirmClearCollege && (
        <ConfirmDialog
          title="Remove saved college name and code?"
          message={
            'This deletes the saved college code and college name. Publishing needs both values, so you must enter them again before you publish.'
          }
          confirmLabel="Remove college"
          busy={clearingCollege}
          error={collegeError}
          onCancel={() => {
            setConfirmClearCollege(false)
            setCollegeError('')
          }}
          onConfirm={clearCollege}
        />
      )}

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h2>Publish connection</h2>
            <p className="muted small">
              Test and production connections are encrypted with Windows secure storage and stay in
              the main process. The renderer only sees the masked form.
            </p>
          </div>
          <span className={`publish-env-badge publish-env-badge-${activeEnvironment}`}>
            Active: {environmentLabel(activeEnvironment)}
          </span>
        </div>

        <div className="publish-env-switch" role="group" aria-label="Active publish environment">
          {['test', 'production'].map((environment) => (
            <button
              key={environment}
              type="button"
              className={
                activeEnvironment === environment
                  ? 'button button-small publish-env-button publish-env-button-active'
                  : 'button button-secondary button-small publish-env-button'
              }
              onClick={() => makePublishEnvironmentActive(environment)}
              disabled={activeEnvironment === environment || publishLoading}
            >
              Use {environmentLabel(environment)}
            </button>
          ))}
        </div>

        {publishLoading ? (
          <p className="muted small">Loading publish connections…</p>
        ) : (
          <>
            <div className="publish-env-tabs" role="tablist" aria-label="Publish profile to edit">
              {['test', 'production'].map((environment) => (
                <button
                  key={environment}
                  type="button"
                  role="tab"
                  aria-selected={profileEnvironment === environment}
                  className={
                    profileEnvironment === environment
                      ? 'publish-env-tab publish-env-tab-active'
                      : 'publish-env-tab'
                  }
                  onClick={() => selectProfileEnvironment(environment)}
                >
                  {environmentLabel(environment)}
                </button>
              ))}
            </div>

            <div className="settings-backup-info">
              <p>
                <span className="settings-label">
                  Saved connection ({environmentLabel(profileEnvironment)})
                </span>
                {currentProfile.configured ? (
                  <code>{currentProfile.connectionStringMasked}</code>
                ) : (
                  'Not configured'
                )}
              </p>
              <p>
                <span className="settings-label">Database</span>
                {currentProfile.database ?? '—'}
              </p>
            </div>

            <div className="form-grid">
              <label className="form-field">
                <span>Connection string</span>
                <input
                  type="password"
                  className="input"
                  value={connectionString}
                  onChange={(event) => setConnectionString(event.target.value)}
                  placeholder={
                    currentProfile.configured
                      ? 'Enter a new connection string to replace the saved one'
                      : 'mongodb+srv://user:password@host'
                  }
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label className="form-field">
                <span>Database name</span>
                <input
                  type="text"
                  className="input"
                  value={publishDatabase}
                  onChange={(event) => setPublishDatabase(event.target.value)}
                  placeholder="classmint_test"
                  spellCheck={false}
                />
              </label>
            </div>

            <div className="settings-actions">
              <button
                type="button"
                className="button button-small"
                onClick={savePublishProfile}
                disabled={
                  savingPublish || !connectionString.trim() || !publishDatabase.trim()
                }
              >
                {savingPublish ? 'Saving…' : 'Save connection'}
              </button>
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={testPublishConnection}
                disabled={testingPublish || !currentProfile.configured}
              >
                {testingPublish ? 'Testing…' : 'Test connection'}
              </button>
              <button
                type="button"
                className="button button-danger-outline button-small"
                onClick={() => {
                  setRemoveProfileError('')
                  setConfirmRemoveProfile(true)
                }}
                disabled={removingProfile || !currentProfile.configured}
              >
                {removingProfile ? 'Removing…' : 'Remove connection'}
              </button>
            </div>
            <p className="settings-note">
              Test connection uses the saved profile. Save a new connection string before testing
              it. If the saved connection string is wrong, remove it and save the correct one.
            </p>
          </>
        )}
      </section>

      {confirmRemoveProfile && (
        <ConfirmDialog
          title={`Remove the ${environmentLabel(profileEnvironment)} publish connection?`}
          message={
            'This deletes the saved connection string and database name for this environment. Local publish records are kept. You must save a connection again before you can publish.'
          }
          confirmLabel="Remove connection"
          busy={removingProfile}
          error={removeProfileError}
          onCancel={() => {
            setConfirmRemoveProfile(false)
            setRemoveProfileError('')
          }}
          onConfirm={removePublishProfile}
        />
      )}

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h2>Backup now</h2>
            <p className="muted small">Save a complete copy wherever you like — a pen drive is a good choice.</p>
          </div>
          <button
            type="button"
            className="button button-small"
            onClick={backupNow}
            disabled={backingUp}
          >
            {backingUp ? 'Saving…' : 'Backup now'}
          </button>
        </div>
        <p className="settings-note">
          A backup is also made automatically when the app starts. The last 14 daily backups are kept
          in the app's Backups folder.
        </p>
        {loading ? (
          <p className="muted small">Loading backup details…</p>
        ) : (
          <div className="settings-backup-info">
            <p>
              <span className="settings-label">Backups folder</span>
              <code>{info?.folder ?? 'Unavailable'}</code>
            </p>
            <p>
              <span className="settings-label">Last automatic backup</span>
              {info?.lastAutomatic ? fileName(info.lastAutomatic) : 'None yet'}
            </p>
            {info?.lastSafety && (
              <p>
                <span className="settings-label">Last pre-restore safety copy</span>
                {fileName(info.lastSafety)}
              </p>
            )}
          </div>
        )}
        <div className="settings-actions">
          <button type="button" className="button button-secondary button-small" onClick={openFolder}>
            Open backups folder
          </button>
        </div>
      </section>

      <section className="settings-card settings-card-danger">
        <div className="settings-card-head">
          <div>
            <h2>Restore a backup</h2>
            <p className="muted small">
              Replace the current timetable with an earlier backup. A safety copy is made first.
            </p>
          </div>
          <button
            type="button"
            className="button button-danger-outline button-small"
            onClick={chooseRestore}
            disabled={choosing || restoring}
          >
            {choosing ? 'Checking…' : 'Restore backup…'}
          </button>
        </div>
        <p className="settings-note">
          Only restore files that came from this app. The chosen file is checked before anything is
          changed, and the app restarts afterwards.
        </p>
      </section>

      {restoreTarget && (
        <ConfirmDialog
          title="Restore this backup?"
          message={`Replace the current timetable with ${fileName(restoreTarget.path)}? It contains ${restoredCounts.sections} section(s) and ${restoredCounts.slots} class(es) for ${restoredCounts.timetables} timetable(s). A safety copy of the current data will be saved first, then the app will restart.`}
          confirmLabel="Restore and restart"
          busy={restoring}
          error={restoreError}
          onCancel={() => {
            setRestoreTarget(null)
            setRestoreError('')
          }}
          onConfirm={confirmRestore}
        />
      )}
    </div>
  )
}
