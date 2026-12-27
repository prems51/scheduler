import { afterAll, describe, expect, it } from 'vitest'
import { MongoClient } from 'mongodb'
import {
  createMongoPublishStore,
  testMongoConnection
} from '../src/main/publishStoreMongo.js'

const uri = process.env.MONGO_TEST_URI
const database = process.env.MONGO_TEST_DB || 'scheduler_publish_test'
const describeMongo = uri ? describe : describe.skip
const prefix = `it-${Date.now()}-`

async function withRawDb(fn) {
  const client = new MongoClient(uri)
  await client.connect()
  try {
    return await fn(client.db(database))
  } finally {
    await client.close()
  }
}

describeMongo('MongoDB PublishStore integration', () => {
  afterAll(async () => {
    if (!uri) return
    await withRawDb(async (db) => {
      await db.collection('schedules').deleteMany({ scheduleKey: { $regex: `^${prefix}` } })
      await db
        .collection('teacherSchedules')
        .deleteMany({ scheduleKey: { $regex: `^${prefix}` } })
    })
  })

  it('is safe to skip when MONGO_TEST_URI is unset', () => {
    expect(uri === undefined || typeof uri === 'string').toBe(true)
  })

  it('stores BSON dates, replaces whole documents, enforces CAS, and pings', async () => {
    if (!uri) return
    const store = createMongoPublishStore({ connectionString: uri, database })
    const sectionKey = `${prefix}section-A`
    const teacherKey = `${prefix}teacher-KN`

    try {
      const first = {
        scheduleKey: sectionKey,
        revision: 1,
        isPublished: true,
        contentHash: 'hash-1',
        publishedAt: '2026-12-25T10:30:00.000Z',
        staleField: 'remove me'
      }
      expect(await store.upsert('section', first, { expectedRevision: null })).toEqual({ ok: true })
      expect(await store.upsert('section', first, { expectedRevision: null })).toEqual({
        ok: false,
        conflict: true
      })

      expect(await store.getMeta('section', sectionKey)).toEqual({
        scheduleKey: sectionKey,
        revision: 1,
        contentHash: 'hash-1',
        isPublished: true,
        publishedAt: '2026-12-25T10:30:00.000Z'
      })
      const rawFirst = await withRawDb((db) =>
        db.collection('schedules').findOne({ scheduleKey: sectionKey })
      )
      expect(rawFirst.publishedAt).toBeInstanceOf(Date)
      expect(rawFirst.staleField).toBe('remove me')

      const second = {
        scheduleKey: sectionKey,
        revision: 2,
        isPublished: true,
        contentHash: 'hash-2',
        publishedAt: '2026-12-25T11:00:00.000Z'
      }
      expect(await store.upsert('section', second, { expectedRevision: 3 })).toEqual({
        ok: false,
        conflict: true
      })
      expect(await store.upsert('section', second, { expectedRevision: 1 })).toEqual({ ok: true })
      const rawSecond = await withRawDb((db) =>
        db.collection('schedules').findOne({ scheduleKey: sectionKey })
      )
      expect(rawSecond).not.toHaveProperty('staleField')
      expect(rawSecond.revision).toBe(2)
      expect(rawSecond.contentHash).toBe('hash-2')
      expect(rawSecond.publishedAt).toBeInstanceOf(Date)

      expect(
        await store.setPublished(
          'section',
          sectionKey,
          { isPublished: false, revision: 3, publishedAt: '2026-12-25T12:00:00.000Z' },
          { expectedRevision: 2 }
        )
      ).toEqual({ ok: true })
      expect(await store.getMeta('section', sectionKey)).toMatchObject({
        revision: 3,
        isPublished: false,
        publishedAt: '2026-12-25T12:00:00.000Z'
      })

      await store.upsert(
        'teacher',
        {
          scheduleKey: teacherKey,
          revision: 1,
          isPublished: true,
          contentHash: 'teacher-hash-1',
          publishedAt: '2026-12-25T10:30:00.000Z'
        },
        { expectedRevision: null }
      )
      const keys = await store.listKeys('section')
      expect(keys.find((entry) => entry.scheduleKey === sectionKey)).toMatchObject({
        revision: 3,
        isPublished: false
      })

      const ping = await testMongoConnection({
        environment: 'test',
        connectionString: uri,
        database
      })
      expect(ping).toMatchObject({ ok: true, database, environment: 'test' })
    } finally {
      await store.close()
    }
  })
})
