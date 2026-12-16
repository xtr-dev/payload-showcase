import type { Payload, PayloadRequest } from 'payload'

import type { Workshop } from '@/payload-types'

/**
 * Reads a workshop the way a visitor is shown it: the published version when it has one.
 *
 * A booking's price, a session's label, the description of a payment and the workshop's name in
 * an email all come from here. A draft saved on top of a published workshop is not public yet,
 * and somebody who may save drafts and not publish (an instructor, src/collections/Workshops.ts)
 * must not change what a visitor pays or reads by saving one.
 *
 * A workshop that was never published has only drafts, and then the newest draft is what there
 * is. Reads with full access: callers are hooks and server code that already decided the visitor
 * may book.
 */
export const workshopAsPublished = async (
  payload: Payload,
  id: number | string,
  req?: PayloadRequest,
): Promise<Workshop> => {
  const stored = await payload.findByID({ collection: 'workshops', id, depth: 0, req })
  if (stored._status === 'published') return stored
  return payload.findByID({ collection: 'workshops', id, depth: 0, draft: true, req })
}
