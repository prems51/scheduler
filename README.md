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
`Timetable Manager Setup 1.0.1.exe`. The app and its runtime dependencies are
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

## Packaged-app test checklist

On a clean Windows PC without Node.js:

1. Install the generated `.exe` and launch Timetable Manager.
2. Confirm first launch creates the database and the app opens without a
   console window.
3. Add timetable data, close the app, relaunch it, and confirm the data
   persists.
4. Export a timetable and confirm the file is saved to the chosen location.
5. Create a backup, restore it, and confirm the timetable data is recovered.
