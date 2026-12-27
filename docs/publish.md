# Publish runbook (Scheduler → ClassMint)

This runbook covers the Publish feature that sends timetable documents from
Timetable Manager (Scheduler) to MongoDB for ClassMint.

The shared data contract is `publish-contract/CONTRACT.md`.

## Contract version and change rules

- The contract version is **`schemaVersion: 1`**. Every section and teacher
  document carries `schemaVersion: 1`.
- **Changes are additive only.** Fields may be added. Fields are never removed,
  renamed, or given a new meaning. ClassMint ignores fields it does not know.
  Adding an optional field needs no version bump, but `CONTRACT.md` must be
  updated.
- Removing, renaming, or re-meaning a field is breaking. It needs a higher
  `schemaVersion`, and Scheduler keeps writing the old shape until ClassMint's
  minimum supported version has moved on.
- The Scheduler tests run the JSON Schemas and fixtures in
  `publish-contract/` (`tests/publish-payload.test.js`).

## Collections

| Collection | Holds | Unique key |
|---|---|---|
| `schedules` | one document per section timetable | `scheduleKey` |
| `teacherSchedules` | one document per teacher timetable | `scheduleKey` |

`scheduleKey` examples:

- Section: `XYZ|BTECH|CSE|5|B|2026-2027`
- Teacher: `XYZ|KN|2026-2027|ODD` (`ODD` or `EVEN` semester of the session)

Scheduler never creates collections or indexes. It upserts documents by
`scheduleKey`, and unpublish sets `isPublished: false` (documents are never
deleted).

## DB admin setup (one time)

Full commands are in `publish-contract/setup-indexes.md`. Summary:

1. Create a dedicated database, for example `scheduler_timetables` (and a
   separate one for testing, for example `scheduler_timetables_test`).
2. Create two users with long random passwords:
   - `scheduler_writer`: `readWrite` on the timetable database only, **no**
     `dbAdmin` role.
   - `classmint_reader`: `read` on the timetable database only. Only the
     ClassMint backend uses this user. The Android app never connects to
     MongoDB.
3. Create the collections and the unique `scheduleKey` indexes, plus the
   listing indexes from `setup-indexes.md`.
4. Give the Scheduler operator the connection strings for the test and
   production databases. Do not commit passwords anywhere.

## Scheduler setup (operator)

### College and timetable identity

1. Open **Settings → College identity** and enter the college code and college
   name. Read the warning. Use the short code only (for example `MIT`), and
   write the name exactly as the college spells it.
   - You can edit the saved values later. Click **Save college** to keep the
     change.
   - Click **Remove college** to delete the saved code and name. Publishing
     needs both values, so you must enter them again before you publish.
   - College code and name lock while any timetable is published in production.
2. Open **Timetable Setup** and create or edit a timetable:
   - Enter the **academic year** as two consecutive years, for example
     `2026-2027`.
   - Choose the **semester type**: **Odd Semester (1, 3, 5, 7)** or
     **Even Semester (2, 4, 6, 8)**. The teacher publish key uses this value.
   - The title is created automatically as
     `Student Timetable 2026-2027 (Odd Semester)`.
3. Add each section and set its **course** and **branch** (for example `B.TECH`
   and `CSE`). Use **Set course/branch for all** to set them for every section
   of the timetable in one step.

Identity fields lock only while a timetable has published documents in
production: academic year, semester type, college code and name, and the section
course, branch, name and semester. Test publications never lock identity.
Unpublish all production rows for that timetable to release the lock.
Duplicating a timetable copies its semester type, but clears the academic year
so you confirm it for the new term.

### Publish connection and page

1. Open **Settings → Publish connection**.
2. Choose the environment tab (**Test** or **Production**), paste the
   connection string, type the database name, and click **Save connection**.
   - The connection string is encrypted with Electron `safeStorage` in the main
     process.
   - The renderer only receives a masked form (for example
     `mongodb+srv://***@host/db`). The raw value never reaches the renderer or
     the logs.
3. Click **Test connection**. A failure message says if the login was rejected,
   the server timed out, or the database cannot be reached.
4. Use **Use Test** / **Use Production** to change the active environment. The
   sidebar badge and the Publish page always show the active environment.
   To delete a saved connection, select its tab and click **Remove connection**.
   This deletes the saved connection string and database name for that
   environment only. Local publish records stay.
5. Open **Publish**:
   - **Summary** shows counts, connection state, and **Publish all changes**.
   - **Sections** and **Teachers** list every schedule with filters, issues and
     row actions.
   - **Verify with server** compares server documents with local records.
   - **Publish history** opens the log screen (`publish_log`).

Production actions ask for an extra confirmation checkbox. Warnings ask for one
explicit confirmation. When a timetable has published documents in production,
its identity fields (college code/name, academic year, semester type, section
course, branch, name, semester) are locked until those schedules are
unpublished. A timetable with a production publication cannot be deleted until
it is unpublished.

## Credential rotation

1. In `mongosh` as the DB admin, change the password for `scheduler_writer`
   (and `classmint_reader` on the ClassMint side):

   ```js
   db.changeUserPassword("scheduler_writer", "<new-long-random-password>")
   ```

2. In Scheduler, open **Settings → Publish connection**, select the matching
   environment tab, paste the new connection string and click **Save
   connection**. The old encrypted profile is replaced.
3. Click **Test connection**.
4. Tell the ClassMint operator to update the reader password in the ClassMint
   backend if `classmint_reader` was rotated.
5. Old credentials stop working as soon as the password changes. If Scheduler
   shows "The database rejected the login", repeat step 2.

Rotating credentials does not lose local publish records. The next publish,
unpublish, verify, or diff uses the new connection string. You can also click
**Remove connection** in Settings to delete a saved profile; local publish
records stay.

## Verify with server

**Verify with server** compares, for the active timetable and environment, the
server's `revision`, `contentHash` and `isPublished` with the local
`publications` table for every schedule key. It reports:

- **Missing on server**: local records say published, the server has no
  document.
- **Different content** / **Different revision**: hash or revision differs.
- **Different published state**: one side is published, the other is withdrawn.
- **Published on server, not tracked here**: a draft schedule has a published
  server document, but local records do not track it.
- **Unknown server document**: a published document for this college and
  academic year that this timetable does not know. Documents for other colleges
  or academic years are ignored.

Safe fixes offered per item:

- **Republish draft to server**: writes the current draft again.
- **Use server version in local records**: copies the server metadata into the
  local `publications` row.
- **Unpublish on server**: sets `isPublished: false` (revision +1); it never
  deletes a document.
- **Clear local published record**: clears a local published row when the
  server has no document (timetable data is untouched).

Every fix is written to `publish_log` with action `verify_fix`.

## What changed

For any schedule that has been published earlier, open the row action **What
changed**. Scheduler fetches the published server document and compares it with
the current draft at day and lecture level: added, removed and changed lectures
per day, plus changes to other fields (title, subjects, teachers, class
teacher, counselors, and so on). If the draft has not changed, it says so.

## Publish history

**Publish history** (`Publish History` in the sidebar) reads `publish_log`. It
shows publish, republish, unpublish, bulk and verify-fix actions, with filters
for action, result, environment, kind, schedule key or error text, and a date
range (UTC date of the log entry). The log is local; it is never sent to the
server.

## Errors, retries and offline use

- Transient errors (network unreachable, DNS, server selection timeout, socket
  timeout) are retried up to 3 attempts in total with exponential backoff
  (250 ms, 500 ms, capped at 2 s).
- Authentication failures are not retried. The message says the database
  rejected the login and points to Settings.
- Messages for the user never include connection strings; any `mongodb://` or
  `mongodb+srv://` text in an error is replaced with `mongodb://[redacted]`.
- A failed attempt never changes local timetable data or an already published
  local row. It only records `last_attempt_at` and `last_error`, so the row
  stays visible as failed and can be retried.
- Operations can be cancelled. Already running items finish; the rest are
  marked cancelled. The app stays responsive during bulk operations.

## Recover from a wrong publish

All recovery steps are safe and do not delete server documents.

1. **You published the wrong content to one schedule**
   - Fix the draft (or restore a backup in Settings if the draft itself is
     wrong; restoring restarts the app and does not change the server).
   - On **Publish**, find the schedule, open **What changed** to check the
     difference, then click **Publish changes** / **Republish**.
   - Or select the row and click **Unpublish** to withdraw it from ClassMint
     until it is ready.

2. **You published a whole timetable to production by mistake**
   - Switch to the **Production** environment.
   - If the timetable must go offline: select the affected rows and click
     **Unpublish**, or use the bulk bar (select all visible rows) and confirm
     the production checkbox.
   - Identity locks release after every production publication row for that
     timetable is unpublished.
   - Then correct the draft and publish again to production when ready.

3. **The server does not match local records** (someone edited MongoDB, a
   machine crashed mid-publish, or a laptop was restored from an old backup)
   - Open **Publish → Verify with server**.
   - Read each drift item and choose the safe fix:
     - Draft is correct, server is old or missing → **Republish draft to server**.
     - Server is correct, local records are old → **Use server version in local
       records**.
     - A document of this college/year should not be published → **Unpublish on
       server**.
     - Local record says published but the server has nothing → **Clear local
       published record**, then publish again if needed.
   - Run **Verify with server** again to confirm there is no drift.

4. **Check what happened**
   - Open **Publish History** and filter by failed/blocked/unpublish, schedule
     key, or date.

If in doubt, take a **Backup now** in Settings before recovery.

## Security checklist

- [ ] Connection strings are stored only encrypted (`safeStorage`) in
      `app_settings`; the renderer receives only the masked form.
- [ ] The raw connection string never reaches the renderer, logs, publish log,
      or error messages (`sanitizeStoreError`, `classifyPublishError`).
- [ ] `contextIsolation` stays on, `nodeIntegration` off; preload exposes only
      the listed `window.api.publish` calls.
- [ ] Every publish IPC handler validates its input (timetable id, kind,
      environment, schedule key, fix action).
- [ ] Publish log details never include credentials.
- [ ] MongoDB users follow least privilege: writer `readWrite`, reader `read`,
      no `dbAdmin` for Scheduler.
- [ ] Scheduler never creates collections or indexes and never deletes server
      documents.

## Performance notes

- Publish status is cached per timetable/environment and invalidated by SQLite
  `total_changes`/`data_version`. A 25-section, 70-teacher timetable stays
  under the 500 ms status target (covered by `tests/publish-status-cache.test.js`).
- Bulk operations run at concurrency 5 by default, with cancel.
- Verify fetches server metadata with two `listKeys` calls (one per kind).
- Publish history reads the local SQLite log; it does not call MongoDB.

## Tests

```powershell
npm.cmd test
```

Optional real MongoDB integration (skipped by default):

```powershell
$env:MONGO_TEST_URI = "mongodb://..."
npx vitest run tests/publish-mongo.integration.test.js
```
