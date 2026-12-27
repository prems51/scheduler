# MongoDB setup (one-time, by the DB admin)

Scheduler writes the timetable documents; ClassMint only reads them. The DB admin creates the
collections, indexes and two separate database users once. **Scheduler never creates indexes or
collections** (CONTRACT.md, sections 2 and 10).

## 1. Users

Use a dedicated database name (shown here as `scheduler_timetables`). Replace the placeholder
passwords with long random values. Keep them in the app's own settings (Scheduler encrypts the
connection string with Electron `safeStorage`; ClassMint keeps its reader credentials in its
backend). Never commit passwords to the repository.

```js
// mongosh (run as a DB admin)
use scheduler_timetables

db.createUser({
  user: "classmint_reader",
  pwd: "<long-random-reader-password>",
  roles: [{ role: "read", db: "scheduler_timetables" }]
})

db.createUser({
  user: "scheduler_writer",
  pwd: "<long-random-writer-password>",
  roles: [{ role: "readWrite", db: "scheduler_timetables" }]
})
```

- `classmint_reader` has only `read` on the timetable database. The Android app never connects
  to MongoDB itself; only the ClassMint backend uses this user.
- `scheduler_writer` has `readWrite` on the timetable database and **no** `dbAdmin` role.
- Both users can read; only `scheduler_writer` can write.

## 2. Indexes

Run these as the DB admin after creating the collections (or let the first index command create
them). `autoIndex: false` is set in `models.js`, so Mongoose never creates them.

```js
use scheduler_timetables

// schedules: one document per section timetable
db.schedules.createIndex(
  { scheduleKey: 1 },
  { unique: true, name: "ux_schedules_scheduleKey" }
)
// Listing / latest-term lookup (CONTRACT.md, section 10)
db.schedules.createIndex(
  { isPublished: 1, college: 1, course: 1, branch: 1, semester: 1, section: 1, academicYear: -1 },
  { name: "ix_schedules_published_catalog" }
)
// Simple published filter by college and academic year
db.schedules.createIndex(
  { isPublished: 1, college: 1, academicYear: -1 },
  { name: "ix_schedules_published_college_year" }
)

// teacherSchedules: one document per teacher timetable
db.teacherSchedules.createIndex(
  { scheduleKey: 1 },
  { unique: true, name: "ux_teacherSchedules_scheduleKey" }
)
// Teacher catalog / latest-term lookup (CONTRACT.md, section 10)
db.teacherSchedules.createIndex(
  { isPublished: 1, college: 1, teacherCode: 1, academicYear: -1 },
  { name: "ix_teacherSchedules_published_catalog" }
)
// Simple published filter by college and academic year
db.teacherSchedules.createIndex(
  { isPublished: 1, college: 1, academicYear: -1 },
  { name: "ix_teacherSchedules_published_college_year" }
)
```

The unique indexes on `scheduleKey` are required in both collections: Scheduler upserts by
`scheduleKey`, and a duplicate key must fail loudly.

## 3. Notes for Scheduler

- Collections: `schedules` and `teacherSchedules` (no separate teachers collection).
- Scheduler only upserts documents by `scheduleKey`; it never drops collections, creates indexes
  or deletes documents (unpublish sets `isPublished: false`).
- The renderer never receives the raw connection string; only a masked form is shown.
- Credentials are never written to logs.
