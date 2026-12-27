# Timetable Manager

## Development

From the project folder, install dependencies and start the desktop app:

```powershell
npm.cmd install
npm.cmd run dev
```

## Tests

Run the lint checks and test suite:

```powershell
npm.cmd test
```

## Build a Windows installer

Build the app and create a per-user NSIS installer:

```powershell
npm.cmd run dist
```

The installer is written to `dist/`, with a name such as
`Timetable Manager Setup 1.2.0.exe`. The app and its runtime dependencies are
packaged together; Node.js is not required on the computer where it is
installed.

The SQLite native addon is unpacked from the ASAR archive. The schema SQL is
bundled into the main-process build, so first launch can create the database
without locating a separate source file.

`npm run dist` also builds the Squirrel.Windows installer and update files in
`dist/squirrel-windows/` (`RELEASES`, `.nupkg` and the Squirrel Setup `.exe`).

## Automatic updates

The app uses `update-electron-app` with the public update service
`update.electronjs.org`. It checks for a newer release on startup and then
once every hour. When a new version is downloaded, the app asks the user to
restart. Update checks run only in the installed (packaged) app.

For auto-updates on Windows, publish a GitHub Release (not a draft or
pre-release) with a SemVer tag such as `v1.0.2`. Attach `RELEASES`, the
`-full.nupkg` file and the Squirrel Setup `.exe` from
`dist/squirrel-windows/`. The repository is `prems51/scheduler` and must stay
public. The `.github/workflows/release.yml` workflow uploads these files with
the NSIS installer when a `v*` tag is pushed.

## Data and restore

The database is stored at `%APPDATA%\Timetable Manager\timetable.db`.
Automatic and manual backups are under the app's `Backups` folder in the same
user-data directory; application logs are under `logs`.

To move data to a new PC, copy a backup to that PC, install and launch the app,
then open **Settings > Restore backup** and select the copied database backup.
The app also makes a safety backup before restoring.

## Publish to ClassMint

The **Publish** page sends section and teacher timetable documents to MongoDB
for the ClassMint app. It works on the active timetable and keeps separate
**test** and **production** environments.

- **Settings > College identity** stores the college code and college name used
  in publish keys. You can edit or remove the saved values, with a warning.
- **Timetable identity** needs an academic year and a semester type (Odd or
  Even). The timetable title is created automatically. Sections need a course
  and branch.
- **Settings > Publish connection** stores each environment's MongoDB
  connection string encrypted with Windows secure storage. The renderer only
  shows a masked version.
- **Publish** shows counts, filters, per-schedule status, validation issues,
  and the actions Publish, Unpublish, Publish changes, Republish, and View
  payload. Production actions need an extra confirmation. Publishing a section
  can offer to publish the affected teachers.
- **What changed** compares a schedule's current draft with its published
  server version, day by day and lecture by lecture.
- **Verify with server** compares the server's revision, hash and published
  state with local records. It reports missing documents, different content or
  revision, untracked draft keys, and unknown documents of the same college and
  year, and offers safe fixes.
- **Publish History** lists the local `publish_log` with filters for action,
  result, environment, kind, search text and date range.
- Network errors are retried with backoff; offline, timeout and login failures
  show clear messages, and a failed attempt never loses local timetable data.
- **Identity lock:** college, timetable and section identity fields lock while
  a timetable is published in production. Test publications never lock them.
  Unpublishing releases the lock.

The data contract is `publish-contract/CONTRACT.md` (contract version
`schemaVersion: 1`). **Contract changes are additive only**: new optional fields
may be added; fields are never removed, renamed, or re-meaned without bumping
`schemaVersion`. Scheduler never creates MongoDB collections or indexes and
never deletes server documents; the DB admin applies
`publish-contract/setup-indexes.md` once.

See [docs/publish.md](docs/publish.md) for the full runbook: DB admin setup,
roles, credential rotation, recovery from a wrong publish, and the security and
performance checklist.

## Version history

### 1.0.0

First stable release.

- **Timetable setup:** create several timetables, add sections by semester, allocate subjects and faculty, and duplicate a timetable for a new term.
- **Master timetable:** place lectures, tutorials, practicals and activities in a weekly grid. Support batches, parallel electives, merged lectures across sections, copy and paste, undo and redo, and conflict checks.
- **Master data:** keep shared lists of teachers, subjects and venues.
- **Constraints:** record "cannot" and "prefer not" timings for teachers, venues and sections, paint them on a grid, add requests by time, and view them as an overlay on the master timetable.
- **Generated views:** view faculty and venue timetables, free periods, and requested unavailability.
- **Export:** write section, faculty and venue sheets to Excel and PDF. Export single files, folders of files, or one combined workbook or PDF. Each printed sheet is one landscape A4 page with legend and signatures.
- **Dashboard:** see totals, section fill, timetable health and quick links.
- **Backup and restore:** restore a backup from Settings. The app makes a backup before a restore and before any database migration.

### 1.0.1

- **Dynamic lecture timings:** each timetable now has its own start time, lecture length, lunch length and period count (5 to 8 periods, with lunch between P4 and P5). A live preview shows the period times. The new times apply to the master timetable, constraints, generated views, PDF and Excel exports. Existing timetables keep the old timings after an automatic migration, with a backup made first.
- **Delete timetable:** a Delete timetable button on Timetable Setup removes a timetable and all of its sections, allocations, classes and availability requests, after a confirmation prompt.
- **PDF lunch timing:** the lunch column is wider and its timing text wraps, so it no longer overflows sideways in exported PDFs.
- **Automatic updates:** the installed app checks GitHub Releases for a new version with `update-electron-app` and asks the user to restart after the download.

### 1.2.0

- **Publish to ClassMint:** a new Publish page sends section and teacher timetable documents to MongoDB, with separate test and production environments. It adds what-changed comparison, server verification with safe fixes, a local Publish History log, bulk actions with cancel, retry and offline handling, and extra confirmation for production actions.
- **Publish identity:** add College identity to Settings (college code and name, with a warning; you can edit or remove the saved values). Add the academic year and Odd/Even semester type to timetables, with an automatic title such as `Student Timetable 2026-2027 (Odd Semester)`. Add course and branch to sections, with a bulk Set course/branch for all action. Teacher publish keys include the semester type: odd is semesters 1, 3, 5, 7 and even is semesters 2, 4, 6, 8.
- **Identity lock:** college, timetable and section identity fields lock only while a timetable is published in production. Unpublishing releases the lock. Test publications never lock identity. A timetable with a production publication cannot be deleted until it is unpublished.
- **Publish connection settings:** store each environment's MongoDB connection string encrypted with Windows secure storage. Use Remove connection to delete a saved connection; local publish records stay.
- **Database migration:** make a backup, then add the publish tables, identity columns and semester type. The publish data contract is in `publish-contract/` and the operator runbook is in `docs/publish.md`.

## Packaged-app test checklist

On a clean Windows PC without Node.js:

1. Install the generated `.exe` and launch Timetable Manager.
2. Confirm first launch creates the database and the app opens without a
   console window.
3. Add timetable data, close the app, relaunch it, and confirm the data
   persists.
4. Export a timetable and confirm the file is saved to the chosen location.
5. Create a backup, restore it, and confirm the timetable data is recovered.
