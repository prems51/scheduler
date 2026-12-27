# Scheduler ⇄ ClassMint Data Contract

**Version:** 1.0 (`schemaVersion: 1`)  
**Status:** FINAL, agreed by the owners of Scheduler (writer) and ClassMint (reader)  
**Date:** 2026-12-25

This document is the **only thing** the two apps share. Scheduler does not know who reads
the data. ClassMint does not know who produces it. If code and this document disagree, this
document wins.

---

## 1. Principles

1. **Self-contained documents.** One document is one complete timetable. ClassMint never needs
   a join, and never needs Scheduler's internal tables.
2. **Scheduler writes, ClassMint reads.** ClassMint never writes to these collections.
3. **Additive changes only.** Fields may be added, never removed or renamed. ClassMint ignores
   fields it does not know.
4. **Times are final strings.** ClassMint displays `startTime` / `endTime` as given. It never
   derives times from period numbers.
5. **Absent means absent.** Optional fields that have no value are omitted. `null` is never
   written. Arrays are always present (possibly empty).

## 2. Access

| Actor | Database user | Role |
|---|---|---|
| Scheduler | `scheduler_writer` | `readWrite` on the timetable database (no `dbAdmin`) |
| ClassMint backend | `classmint_reader` | `read` on the timetable database |

The Android app **must not** connect to MongoDB directly. It talks to the ClassMint backend,
which uses the read-only user. Scheduler never creates indexes or collections; the DB admin
creates them once (section 10).

## 3. Collections

| Collection | Holds | Unique key |
|---|---|---|
| `schedules` | one document per section timetable | `scheduleKey` |
| `teacherSchedules` | one document per teacher timetable | `scheduleKey` |

There is **no separate teachers collection**. The teacher directory is derived from
`teacherSchedules` (section 9.3).

## 4. Common rules

### 4.1 Normalization
Applied to `college`, `course`, `branch`, `section`, teacher codes, subject codes and venue
codes: trim, collapse inner whitespace to a single space, convert to UPPERCASE. The character
`|` is forbidden in these values. Human-readable names (`collegeName`, `subjectName`,
`teacherName`, `title`) are stored as typed.

### 4.2 Types
| Value | Type | Example |
|---|---|---|
| time | string `"HH:mm"`, 24-hour, local time, zero-padded | `"09:05"` |
| `effectiveFrom` | string `"YYYY-MM-DD"` | `"2026-07-14"` |
| `publishedAt` | BSON Date (UTC) | |
| `academicYear` | string `"YYYY-YYYY"`, second year = first + 1 | `"2026-2027"` |
| `semester` | number 1 to 10 | `5` |

### 4.3 Schedule keys
- Section: `COLLEGE|COURSE|BRANCH|SEMESTER|SECTION|ACADEMICYEAR`  
  Example: `XYZ|BTECH|CSE|5|B|2026-2027`
- Teacher: `COLLEGE|TEACHERCODE|ACADEMICYEAR|SEMESTERTYPE`  
  Example: `XYZ|KN|2026-2027|ODD`

`SEMESTERTYPE` is `ODD` (semesters 1, 3, 5, 7) or `EVEN` (semesters 2, 4, 6, 8).
The same teacher in the same academic year has one document for the odd semester and
one for the even semester.

`college` always holds the college **code** (e.g. `XYZ`), never the full name.

### 4.4 Days
Keys `monday`, `tuesday`, `wednesday`, `thursday`, `friday`, `saturday`. Each is an array of
lecture entries sorted by `startTime`, then `typeOf`, `subject`, `batch`, `venue`. A day without
classes is `[]`.

## 5. Section document (`schedules`)

| Field | Type | Required | Notes |
|---|---|---|---|
| `schemaVersion` | number | yes | `1` |
| `scheduleKey` | string | yes | section key (4.3) |
| `college` | string | yes | college code |
| `collegeName` | string | yes | display name |
| `course` | string | yes | normalized, e.g. `BTECH` |
| `branch` | string | yes | normalized, e.g. `CSE` |
| `semester` | number | yes | 1 to 10 |
| `section` | string | yes | e.g. `B` |
| `academicYear` | string | yes | `"2026-2027"` |
| `title` | string | yes | Scheduler builds it from the academic year and semester type, e.g. "Student Timetable 2026-2027 (Odd Semester)" |
| `effectiveFrom` | string | no | w.e.f. date |
| `classOC` | string | no | class in-charge |
| `counselors` | string | no | comma-separated |
| `isPublished` | boolean | yes | see section 8 |
| `revision` | number | yes | starts at 1, +1 on every change |
| `publishedAt` | Date | yes | time of the last change |
| `contentHash` | string | yes | SHA-256 hex, section 8.3 |
| `subjects` | `[{code, name}]` | yes | only subjects used in this document (no activities) |
| `teachers` | `[{code, name}]` | yes | only teachers used in this document |
| `monday` … `saturday` | `[Lecture]` | yes | section 6 |

### 6. Lecture entry (section document)

| Field | Type | Required | Notes |
|---|---|---|---|
| `subject` | string | yes | subject code. For `typeOf: "A"` it holds the activity label (e.g. `SUPER - 30`, `Sports`) |
| `subjectName` | string | no | absent for activities |
| `typeOf` | `"L" \| "T" \| "P" \| "A"` | yes | Lecture, Tutorial, Practical, Activity |
| `batch` | string | no | `"B1"` / `"B2"` (section name + batch number). Absent = whole section |
| `startTime` | string | yes | |
| `endTime` | string | yes | later than `startTime`. May span the lunch break; display it as given |
| `teachers` | `[string]` | yes | teacher codes, one or more. `[]` for activities |
| `venue` | string | no | venue code |
| `electiveGroup` | string | no | opaque id. Entries with the same `electiveGroup`, day and time are **parallel options**; the student attends one |
| `mergeGroup` | string | no | opaque id of a lecture merged across sections |
| `mergedWith` | `[string]` | no | the other section names in the same merge group |

## 7. Teacher document (`teacherSchedules`)

| Field | Type | Required | Notes |
|---|---|---|---|
| `schemaVersion` | number | yes | `1` |
| `scheduleKey` | string | yes | teacher key (4.3) |
| `college` | string | yes | college code |
| `collegeName` | string | yes | |
| `teacherCode` | string | yes | normalized |
| `teacherName` | string | yes | |
| `academicYear` | string | yes | |
| `isPublished`, `revision`, `publishedAt`, `contentHash` | | yes | as in section 5 |
| `monday` … `saturday` | `[TeacherLecture]` | yes | |

**TeacherLecture:**

| Field | Type | Required | Notes |
|---|---|---|---|
| `subject` | string | yes | code, or label for activities |
| `subjectName` | string | no | |
| `typeOf` | `"L" \| "T" \| "P" \| "A"` | yes | |
| `startTime`, `endTime` | string | yes | |
| `venue` | string | no | |
| `electiveGroup` | string | no | |
| `classes` | `[{course, branch, semester, section, batch?}]` | yes | The classes taught in this slot. `batch` lives **here**, not at entry level |

The semester type (`ODD` or `EVEN`) is part of `scheduleKey`; it is not a separate field in the
document. The same teacher in the same academic year has one document for the odd semester and
one for the even semester.

A merged lecture (same day, times, type, subject and venue across several sections) is **one**
entry with several items in `classes`. The teacher document is built from the draft timetable;
it does not depend on whether the section documents are published.

## 8. Lifecycle

1. **Publish:** the document is written with `isPublished: true`. First write has
   `revision: 1`.
2. **Change:** any change to content or to `isPublished` increases `revision` by exactly 1 and
   updates `publishedAt`. Publishing identical content again changes nothing.
3. **Content hash:** SHA-256 (lowercase hex) of the canonical JSON of the document (keys sorted
   recursively, UTF-8, no whitespace), **excluding** `_id`, `isPublished`, `revision`,
   `publishedAt` and `contentHash`.
4. **Unpublish:** `isPublished: false`, `revision` + 1. The document is **never deleted**, so
   ClassMint can say "withdrawn" instead of "never published". Re-publish sets it back to
   `true`.
5. **No stale fields:** a write replaces the whole document.

## 9. Reading rules for ClassMint

1. **Always filter** `isPublished: true` when listing or fetching for display.
2. **Which term:** for the same (college, course, branch, semester, section) use the document
   with the **highest** `academicYear`. Same for teachers (college, teacherCode).
3. **Catalog (dropdowns)** comes from published documents: distinct college, course, branch,
   semester, section from `schedules`; the teacher directory (`teacherCode`, `teacherName`) from
   `teacherSchedules`. Users choose from lists and never type these values. A teacher whose
   schedule is not published will not appear in the directory.
4. **Not found vs withdrawn:** no document = "Not published yet". Document with
   `isPublished: false` = "No longer available".
5. **Batch filter:** show entries without `batch` plus entries of the student's batch.
6. **Elective filter:** within an `electiveGroup`, show only the student's chosen elective.
7. **Merged lectures** appear once per section document; do not duplicate them.
8. **Caching:** store the document with `revision` and `contentHash`. On app start or
   pull-to-refresh, ask the backend for the current `revision`/`contentHash` first, and download
   the full document only when they differ.
9. **Versions:** if `schemaVersion` is higher than the app supports, ask the user to update.
   Ignore unknown fields.
10. **Never expose** `_id` or Mongo internals to the app.

## 10. Indexes (created once by the DB admin)

```
schedules:
  { scheduleKey: 1 }                                                            unique
  { isPublished: 1, college: 1, course: 1, branch: 1, semester: 1, section: 1, academicYear: -1 }

teacherSchedules:
  { scheduleKey: 1 }                                                            unique
  { isPublished: 1, college: 1, teacherCode: 1, academicYear: -1 }
```

## 11. Change policy

- Adding an optional field: allowed, no version bump. Update this document.
- Anything that removes, renames or changes the meaning of a field: **breaking**. Increase
  `schemaVersion`, and keep writing the old shape until ClassMint's minimum supported version
  has moved on.
- Both apps keep a copy of the JSON Schemas and fixtures in `publish-contract/` and run them in
  their tests.

## 12. Examples

### 12.1 Section document

```json
{
  "schemaVersion": 1,
  "scheduleKey": "XYZ|BTECH|CSE|5|B|2026-2027",
  "college": "XYZ",
  "collegeName": "XYZ Institute of Technology",
  "course": "BTECH",
  "branch": "CSE",
  "semester": 5,
  "section": "B",
  "academicYear": "2026-2027",
  "title": "Students Timetable 2026-27 (Odd Semester)",
  "effectiveFrom": "2026-07-14",
  "classOC": "Ms. Prachi Gupta",
  "isPublished": true,
  "revision": 3,
  "publishedAt": "2026-12-25T10:30:00.000Z",
  "contentHash": "3b7e5c1d9a2f4e6b8c0d1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f",
  "subjects": [
    { "code": "BCS501", "name": "Database Management System" },
    { "code": "BCS551", "name": "DBMS Lab" },
    { "code": "MNPM501", "name": "Elective A" },
    { "code": "HTCS501", "name": "Elective B" }
  ],
  "teachers": [
    { "code": "KN", "name": "Ms. Kanchan" },
    { "code": "PAG", "name": "Ms. Prachi Gupta" },
    { "code": "ATS", "name": "Dr. Amit Sharma" },
    { "code": "VB", "name": "Dr. V. Bansal" },
    { "code": "RUG", "name": "Mr. R. Gupta" }
  ],
  "monday": [
    { "subject": "BCS501", "subjectName": "Database Management System", "typeOf": "L",
      "startTime": "09:05", "endTime": "10:00", "teachers": ["KN"], "venue": "B-321" },
    { "subject": "BCS551", "subjectName": "DBMS Lab", "typeOf": "P", "batch": "B1",
      "startTime": "10:55", "endTime": "12:45", "teachers": ["PAG", "ATS"], "venue": "LAB-2" },
    { "subject": "BCS551", "subjectName": "DBMS Lab", "typeOf": "P", "batch": "B2",
      "startTime": "10:55", "endTime": "12:45", "teachers": ["KN"], "venue": "LAB-3" }
  ],
  "tuesday": [
    { "subject": "HTCS501", "subjectName": "Elective B", "typeOf": "L", "electiveGroup": "E1",
      "startTime": "10:00", "endTime": "10:55", "teachers": ["RUG"], "venue": "B-322" },
    { "subject": "MNPM501", "subjectName": "Elective A", "typeOf": "L", "electiveGroup": "E1",
      "startTime": "10:00", "endTime": "10:55", "teachers": ["VB"], "venue": "B-321" }
  ],
  "wednesday": [
    { "subject": "BCS501", "subjectName": "Database Management System", "typeOf": "L",
      "startTime": "13:40", "endTime": "14:35", "teachers": ["KN"], "venue": "B-321",
      "mergeGroup": "M1", "mergedWith": ["C"] }
  ],
  "thursday": [],
  "friday": [
    { "subject": "SUPER - 30", "typeOf": "A",
      "startTime": "15:30", "endTime": "16:25", "teachers": [] }
  ],
  "saturday": []
}
```

### 12.2 Teacher document

```json
{
  "schemaVersion": 1,
  "scheduleKey": "XYZ|KN|2026-2027|ODD",
  "college": "XYZ",
  "collegeName": "XYZ Institute of Technology",
  "teacherCode": "KN",
  "teacherName": "Ms. Kanchan",
  "academicYear": "2026-2027",
  "isPublished": true,
  "revision": 2,
  "publishedAt": "2026-12-25T10:30:00.000Z",
  "contentHash": "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "monday": [
    { "subject": "BCS501", "subjectName": "Database Management System", "typeOf": "L",
      "startTime": "09:05", "endTime": "10:00", "venue": "B-321",
      "classes": [{ "course": "BTECH", "branch": "CSE", "semester": 5, "section": "B" }] },
    { "subject": "BCS551", "subjectName": "DBMS Lab", "typeOf": "P",
      "startTime": "10:55", "endTime": "12:45", "venue": "LAB-3",
      "classes": [{ "course": "BTECH", "branch": "CSE", "semester": 5, "section": "B", "batch": "B2" }] }
  ],
  "tuesday": [],
  "wednesday": [
    { "subject": "BCS501", "subjectName": "Database Management System", "typeOf": "L",
      "startTime": "13:40", "endTime": "14:35", "venue": "B-321",
      "classes": [
        { "course": "BTECH", "branch": "CSE", "semester": 5, "section": "B" },
        { "course": "BTECH", "branch": "CSE", "semester": 5, "section": "C" }
      ] }
  ],
  "thursday": [],
  "friday": [],
  "saturday": []
}
```
