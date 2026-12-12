import { headers } from 'next/headers'
import type { ServerFunctionClientArgs } from 'payload'

import { getUser, isViewerUser } from '@/access'
import { VIEWER_READ_ONLY_MESSAGE } from '@/access/viewer'

import { getPayloadClient } from './payload'

/**
 * The admin panel's server functions the read-only viewer may call: the ones that render a
 * list, a document or a field, or work out a form's state. Payload has others that write
 * (scheduling a publish, copying a document's data between locales), and a later version may
 * add more, so this is a list of what is allowed and everything else is refused.
 */
export const VIEWER_SERVER_FUNCTIONS = new Set([
  'form-state',
  'table-state',
  'render-document',
  'render-document-slots',
  'render-field',
  'render-list',
  'render-widget',
  'get-default-layout',
  'get-folder-results-component-and-data',
  'slugify',
])

/**
 * Returns the call the viewer is allowed to make in place of `call`, or throws.
 *
 * `form-state` is passed on without its two locking flags. With them Payload records in
 * `payload-locked-documents` that the caller is editing the document, straight through the
 * database adapter, where no access function is asked. The viewer edits nothing, and a lock of
 * its own would show the real admin a "being edited by" dialog.
 */
export const viewerServerFunction = (call: ServerFunctionClientArgs): ServerFunctionClientArgs => {
  if (!VIEWER_SERVER_FUNCTIONS.has(call.name)) throw new Error(VIEWER_READ_ONLY_MESSAGE)
  if (call.name !== 'form-state') return call
  return { ...call, args: { ...call.args, returnLockStatus: false, updateLastEdited: false } }
}

/**
 * Checks a server function call of the admin panel before Payload handles it: unchanged for
 * everyone but the read-only viewer, narrowed or refused for the viewer. Used by the admin
 * layout (src/app/(payload)/layout.tsx).
 */
export const checkServerFunction = async (
  call: ServerFunctionClientArgs,
): Promise<ServerFunctionClientArgs> => {
  const payload = await getPayloadClient()
  const { user } = await payload.auth({ headers: await headers() })
  return isViewerUser(getUser({ user } as Parameters<typeof getUser>[0]))
    ? viewerServerFunction(call)
    : call
}
