import { contextBridge, ipcRenderer } from 'electron'

// The renderer has no Node access (contextIsolation on, nodeIntegration off).
// Every main-process call it can make is listed here.
const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args)

const api = {
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  },

  teachers: {
    list: () => invoke('teachers:list'),
    save: (teacher) => invoke('teachers:save', teacher),
    delete: (id) => invoke('teachers:delete', id)
  },

  subjects: {
    list: () => invoke('subjects:list'),
    save: (subject) => invoke('subjects:save', subject),
    delete: (id) => invoke('subjects:delete', id)
  },

  venues: {
    list: () => invoke('venues:list'),
    save: (venue) => invoke('venues:save', venue),
    delete: (id) => invoke('venues:delete', id)
  },

  timetables: {
    list: () => invoke('timetables:list'),
    get: (id) => invoke('timetables:get', id),
    save: (timetable) => invoke('timetables:save', timetable),
    delete: (id) => invoke('timetables:delete', id),
    validate: (id) => invoke('timetable:validate', id),
    duplicate: (id, title) => invoke('timetables:duplicate', id, title),
    overview: (id) => invoke('timetables:overview', id)
  },

  app: {
    setEditorDirty: (dirty) => ipcRenderer.send('app:editor-dirty', Boolean(dirty))
  },

  backups: {
    info: () => invoke('backup:info'),
    now: () => invoke('backup:now'),
    pickRestore: () => invoke('backup:pick-restore'),
    inspect: (path) => invoke('backup:inspect', path),
    restore: (path) => invoke('backup:restore', path),
    openFolder: () => invoke('backup:open-folder')
  },

  logs: {
    error: (payload) => invoke('logs:renderer', payload)
  },

  sections: {
    list: (timetableId) => invoke('sections:list', timetableId),
    save: (section) => invoke('sections:save', section),
    delete: (id) => invoke('sections:delete', id)
  },

  settings: {
    getCollege: () => invoke('settings:get-college'),
    saveCollege: (payload) => invoke('settings:save-college', payload),
    deleteCollege: () => invoke('settings:delete-college')
  },

  identity: {
    status: (timetableId) => invoke('identity:status', timetableId),
    options: () => invoke('identity:options'),
    setCourseBranchForAll: (timetableId, payload) =>
      invoke('identity:set-course-branch-all', timetableId, payload),
    hygiene: () => invoke('identity:hygiene'),
    validate: (timetableId) => invoke('publish:validate', timetableId)
  },

  publish: {
    // Connection settings (encrypted in the main process; masked here)
    getSettings: () => invoke('publish:settings:get'),
    saveProfile: (payload) => invoke('publish:settings:save-profile', payload),
    setEnvironment: (environment) => invoke('publish:settings:set-environment', environment),
    removeProfile: (environment) => invoke('publish:settings:remove-profile', environment),
    testConnection: (environment) => invoke('publish:settings:test-connection', environment),

    // Status and operations (environment defaults to the active one)
    statuses: (timetableId, environment) => invoke('publish:statuses', timetableId, environment),
    section: (timetableId, sectionId, options = {}) =>
      invoke('publish:section', timetableId, sectionId, options),
    teacher: (timetableId, teacherId, options = {}) =>
      invoke('publish:teacher', timetableId, teacherId, options),
    unpublish: (timetableId, kind, scheduleKey, options = {}) =>
      invoke('publish:unpublish', timetableId, kind, scheduleKey, options),
    republish: (timetableId, kind, scheduleKey, options = {}) =>
      invoke('publish:republish', timetableId, kind, scheduleKey, options),
    // Pass options.jobId (e.g. crypto.randomUUID()) if you want to call
    // cancelBulk(jobId) while this promise is still running.
    bulk: (timetableId, options = {}) => invoke('publish:bulk', timetableId, options),
    cancelBulk: (jobId) => invoke('publish:cancel-bulk', jobId),
    log: (limit = 100) => invoke('publish:log', limit),
    history: (filters = {}) => invoke('publish:history', filters),
    payload: (timetableId, kind, scheduleKey) =>
      invoke('publish:payload', timetableId, kind, scheduleKey),
    diff: (timetableId, kind, scheduleKey, environment) =>
      invoke('publish:diff', timetableId, kind, scheduleKey, environment),
    verify: (timetableId, environment) => invoke('publish:verify', timetableId, environment),
    verifyFix: (timetableId, payload = {}) => invoke('publish:verify-fix', timetableId, payload),
    remoteKeys: (kind, environment) => invoke('publish:remote-keys', kind, environment)
  },

  allocations: {
    list: (sectionId) => invoke('allocations:list', sectionId),
    save: (sectionId, subjectId, teacherIds) =>
      invoke('allocations:save', sectionId, subjectId, teacherIds),
    delete: (id) => invoke('allocations:delete', id)
  },

  slots: {
    listBySection: (sectionId) => invoke('slots:listBySection', sectionId),
    save: (slot, teacherIds = [], slotId = null, options = {}) =>
      invoke('slots:save', slot, teacherIds, slotId, options),
    check: (slot, teacherIds = [], slotId = null, options = {}) =>
      invoke('slots:check', slot, teacherIds, slotId, options),
    busy: (timetableId, day, startPeriod, span, ignoreSlotId = null, mergeGroup = null) =>
      invoke('slots:busy', timetableId, day, startPeriod, span, ignoreSlotId, mergeGroup),
    mergeCandidates: (slot, teacherIds = [], slotId = null) =>
      invoke('slots:merge-candidates', slot, teacherIds, slotId),
    joinMerge: (slot, candidateSlotId) => invoke('slots:join-merge', slot, candidateSlotId),
    leaveGroup: (slotId, slot = null, teacherIds = null, options = {}) =>
      invoke('slots:leave-group', slotId, slot, teacherIds, options),
    delete: (id) => invoke('slots:delete', id)
  },

  availability: {
    get: (timetableId, targetType, targetId) =>
      invoke('availability:get', timetableId, targetType, targetId),
    save: (timetableId, targetType, targetId, cells = [], note = '') =>
      invoke('availability:save', timetableId, targetType, targetId, cells, note),
    matrix: (timetableId, targetType, targetId) =>
      invoke('availability:matrix', timetableId, targetType, targetId),
    summary: (timetableId, targetType) =>
      invoke('availability:summary', timetableId, targetType),
    copy: (timetableId, fromType, fromId, toType, toId) =>
      invoke('availability:copy', timetableId, fromType, fromId, toType, toId)
  },

  views: {
    faculty: (timetableId, teacherId) => invoke('views:faculty', timetableId, teacherId),
    venue: (timetableId, venueId) => invoke('views:venue', timetableId, venueId),
    free: (timetableId, kind, id) => invoke('views:free', timetableId, kind, id),
    summary: (timetableId) => invoke('views:summary', timetableId)
  },

  exportData: {
    chooseFolder: () => invoke('export:choose-folder'),
    // format: 'excel' | 'pdf' | 'both' ("both" writes the workbook and its
    // PDF twin; the single flow asks for one path and derives the other).
    single: (kind, timetableId, id, format) => invoke('export:single', kind, timetableId, id, format),
    one: (timetableId, kind, id, dir, format) =>
      invoke('export:one', timetableId, kind, id, dir, format),
    combined: (timetableId, kind, dir, format) => invoke('export:combined', timetableId, kind, dir, format),
    preview: (kind, timetableId, id) => invoke('export:preview', kind, timetableId, id),
    openFolder: (folder) => invoke('export:open-folder', folder)
  }
}

try {
  contextBridge.exposeInMainWorld('api', api)
} catch (error) {
  console.error('Preload failed to expose the API:', error)
}
