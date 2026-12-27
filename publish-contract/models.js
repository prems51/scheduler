// ClassMint backend: READ-ONLY Mongoose models for the Scheduler <-> ClassMint contract v1.
// Source of truth: CONTRACT.md. Scheduler writes these collections; ClassMint only reads.
// Use .lean() for reads and a projection that excludes _id.
const mongoose = require('mongoose');
const { Schema } = mongoose;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

// Read-only: Mongoose must not create collections or indexes, and must not add timestamps
// or __v. The DB admin creates the indexes once (CONTRACT.md, section 10).
const baseOptions = {
  timestamps: false,
  versionKey: false,
  autoIndex: false,
  autoCreate: false,
};

const codeName = new Schema(
  {
    code: { type: String, required: true },
    name: { type: String, required: true },
  },
  { _id: false }
);

// ---------- Section schedule ----------
const sectionLecture = new Schema(
  {
    subject: { type: String, required: true },       // subject code, or the label when typeOf is 'A'
    subjectName: String,                              // absent for activities
    typeOf: { type: String, enum: ['L', 'T', 'P', 'A'], required: true },
    batch: String,                                    // "B1" / "B2"; absent = whole section
    startTime: { type: String, required: true, match: HHMM },
    endTime: { type: String, required: true, match: HHMM },
    teachers: { type: [String], default: [] },        // teacher CODES (one or more)
    venue: String,
    electiveGroup: String,                            // same group + same time = parallel options
    mergeGroup: String,
    mergedWith: [String],                             // other section names in the merge group
  },
  { _id: false }
);

// ---------- Teacher schedule ----------
const classRef = new Schema(
  {
    course: { type: String, required: true },
    branch: { type: String, required: true },
    semester: { type: Number, required: true },
    section: { type: String, required: true },
    batch: String,
  },
  { _id: false }
);

const teacherLecture = new Schema(
  {
    subject: { type: String, required: true },
    subjectName: String,
    typeOf: { type: String, enum: ['L', 'T', 'P', 'A'], required: true },
    startTime: { type: String, required: true, match: HHMM },
    endTime: { type: String, required: true, match: HHMM },
    venue: String,
    electiveGroup: String,
    classes: { type: [classRef], default: [] },
  },
  { _id: false }
);

const dayFields = (lectureSchema) =>
  Object.fromEntries(DAYS.map((d) => [d, { type: [lectureSchema], default: [] }]));

const scheduleSchema = new Schema(
  {
    schemaVersion: { type: Number, required: true },
    scheduleKey: { type: String, required: true },    // COLLEGE|COURSE|BRANCH|SEMESTER|SECTION|ACADEMICYEAR
    college: { type: String, required: true },        // college CODE
    collegeName: { type: String, required: true },
    course: { type: String, required: true },
    branch: { type: String, required: true },
    semester: { type: Number, required: true, min: 1, max: 10 },
    section: { type: String, required: true },
    academicYear: { type: String, required: true },   // "2026-2027"
    title: { type: String, required: true },
    effectiveFrom: String,                            // "YYYY-MM-DD"
    classOC: String,
    counselors: String,
    isPublished: { type: Boolean, required: true },
    revision: { type: Number, required: true },
    publishedAt: { type: Date, required: true },
    contentHash: { type: String, required: true },
    subjects: { type: [codeName], default: [] },
    teachers: { type: [codeName], default: [] },
    ...dayFields(sectionLecture),
  },
  baseOptions
);

const teacherScheduleSchema = new Schema(
  {
    schemaVersion: { type: Number, required: true },
    scheduleKey: { type: String, required: true },    // COLLEGE|TEACHERCODE|ACADEMICYEAR|SEMESTERTYPE
    college: { type: String, required: true },
    collegeName: { type: String, required: true },
    teacherCode: { type: String, required: true },
    teacherName: { type: String, required: true },
    academicYear: { type: String, required: true },
    isPublished: { type: Boolean, required: true },
    revision: { type: Number, required: true },
    publishedAt: { type: Date, required: true },
    contentHash: { type: String, required: true },
    ...dayFields(teacherLecture),
  },
  baseOptions
);

// Collection names are the 3rd argument.
const Schedule = mongoose.model(
  'Schedule',
  scheduleSchema,
  process.env.SCHEDULE_COLLECTION || 'schedules'
);
const TeacherSchedule = mongoose.model(
  'TeacherSchedule',
  teacherScheduleSchema,
  process.env.TEACHER_SCHEDULE_COLLECTION || 'teacherSchedules'
);

module.exports = { Schedule, TeacherSchedule, DAYS };
