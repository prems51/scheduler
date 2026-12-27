import { describe, expect, it } from 'vitest'
import { deriveScheduleStatus, PUBLISH_STATUSES } from '../desktop-shared/publishStatus.js'

describe('desktop-shared/publishStatus deriveScheduleStatus', () => {
  it('returns not_published when there is no publication row', () => {
    expect(
      deriveScheduleStatus({ draftExists: true, draftHash: 'h1', publication: null })
    ).toEqual({ status: PUBLISH_STATUSES.NOT_PUBLISHED, failed: false, blocked: false })
  })

  it('returns published when the draft hash equals the published hash', () => {
    const publication = { status: 'published', content_hash: 'h1', revision: 1 }
    expect(
      deriveScheduleStatus({ draftExists: true, draftHash: 'h1', publication })
    ).toEqual({ status: PUBLISH_STATUSES.PUBLISHED, failed: false, blocked: false })
  })

  it('returns changes_pending after an edit and published again after undo', () => {
    const publication = { status: 'published', content_hash: 'h1', revision: 1 }
    expect(
      deriveScheduleStatus({ draftExists: true, draftHash: 'h2', publication }).status
    ).toBe(PUBLISH_STATUSES.CHANGES_PENDING)
    expect(
      deriveScheduleStatus({ draftExists: true, draftHash: 'h1', publication }).status
    ).toBe(PUBLISH_STATUSES.PUBLISHED)
  })

  it('returns unpublished after a successful unpublish (draft row with revision)', () => {
    const publication = { status: 'draft', content_hash: 'h1', revision: 2 }
    expect(
      deriveScheduleStatus({ draftExists: true, draftHash: 'h1', publication }).status
    ).toBe(PUBLISH_STATUSES.UNPUBLISHED)
  })

  it('returns removed_from_draft when published on the server but absent from the draft', () => {
    const publication = { status: 'published', content_hash: 'h1', revision: 1 }
    expect(
      deriveScheduleStatus({ draftExists: false, draftHash: null, publication })
    ).toEqual({ status: PUBLISH_STATUSES.REMOVED_FROM_DRAFT, failed: false, blocked: false })
  })

  it('keeps the status and adds failed when a failed attempt row still says published', () => {
    const publication = {
      status: 'published',
      content_hash: 'h1',
      revision: 1,
      last_error: 'network down'
    }
    expect(
      deriveScheduleStatus({ draftExists: true, draftHash: 'h1', publication })
    ).toEqual({ status: PUBLISH_STATUSES.PUBLISHED, failed: true, blocked: false })
    expect(
      deriveScheduleStatus({ draftExists: true, draftHash: 'h2', publication })
    ).toEqual({ status: PUBLISH_STATUSES.CHANGES_PENDING, failed: true, blocked: false })
  })

  it('adds the blocked overlay from validation errors', () => {
    expect(
      deriveScheduleStatus({
        draftExists: true,
        draftHash: 'h1',
        publication: null,
        blocked: true
      })
    ).toEqual({ status: PUBLISH_STATUSES.NOT_PUBLISHED, failed: false, blocked: true })
  })
})
