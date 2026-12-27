import { describe, expect, it } from 'vitest'
import { createMemoryPublishStore } from '../src/main/publishStoreMemory.js'

describe('PublishStore in-memory fake', () => {
  it('replaces whole documents, enforces CAS revisions, and lists keys', async () => {
    const store = createMemoryPublishStore()
    await store.upsert(
      'section',
      {
        scheduleKey: 'K-A',
        revision: 1,
        isPublished: true,
        contentHash: 'hash-1',
        publishedAt: '2026-12-25T10:30:00.000Z',
        staleField: 'remove me'
      },
      { expectedRevision: null }
    )

    expect(await store.getMeta('section', 'K-A')).toEqual({
      scheduleKey: 'K-A',
      revision: 1,
      contentHash: 'hash-1',
      isPublished: true,
      publishedAt: '2026-12-25T10:30:00.000Z'
    })

    expect(
      await store.upsert(
        'section',
        { scheduleKey: 'K-A', revision: 1, isPublished: true, contentHash: 'x' },
        { expectedRevision: null }
      )
    ).toEqual({ ok: false, conflict: true })
    expect(
      await store.upsert(
        'section',
        { scheduleKey: 'K-A', revision: 2, isPublished: true, contentHash: 'hash-2' },
        { expectedRevision: 7 }
      )
    ).toEqual({ ok: false, conflict: true })

    expect(
      await store.upsert(
        'section',
        {
          scheduleKey: 'K-A',
          revision: 2,
          isPublished: true,
          contentHash: 'hash-2',
          publishedAt: '2026-12-25T11:00:00.000Z'
        },
        { expectedRevision: 1 }
      )
    ).toEqual({ ok: true })
    const document = await store.getDocument('section', 'K-A')
    expect(document).not.toHaveProperty('staleField')
    expect(document.revision).toBe(2)

    expect(
      await store.setPublished(
        'section',
        'K-A',
        { isPublished: false, revision: 3, publishedAt: '2026-12-25T12:00:00.000Z' },
        { expectedRevision: 2 }
      )
    ).toEqual({ ok: true })
    expect(await store.getMeta('section', 'K-A')).toMatchObject({
      revision: 3,
      isPublished: false,
      publishedAt: '2026-12-25T12:00:00.000Z'
    })
    expect(
      await store.setPublished(
        'section',
        'K-A',
        { isPublished: true, revision: 4, publishedAt: '2026-12-25T12:05:00.000Z' },
        { expectedRevision: 2 }
      )
    ).toEqual({ ok: false, conflict: true })

    await store.upsert(
      'teacher',
      {
        scheduleKey: 'T-B',
        revision: 1,
        isPublished: true,
        contentHash: 'th-1',
        publishedAt: '2026-12-25T10:30:00.000Z'
      },
      { expectedRevision: null }
    )
    expect((await store.listKeys('section')).map((entry) => entry.scheduleKey)).toEqual(['K-A'])
    expect((await store.listKeys('teacher')).map((entry) => entry.scheduleKey)).toEqual(['T-B'])
    await expect(store.listKeys('other')).rejects.toThrow(/Unknown publish kind/i)
  })
})
