import {
  APIError,
  type Access,
  type CollectionBeforeOperationHook,
  type CollectionConfig,
} from 'payload'

import { formatSlug } from '@/hooks/slugify'
import { perms } from '@/permissions'

export const WORKSHOP_LEVELS = [
  { label: 'First time on the wheel', value: 'beginner' },
  { label: 'Some experience', value: 'intermediate' },
  { label: 'Confident maker', value: 'advanced' },
  { label: 'All levels', value: 'all' },
] as const

export const WORKSHOP_FORMATS = [
  { label: 'One-off class', value: 'one-off' },
  { label: 'Multi-week course', value: 'course' },
] as const

/** What everybody reads, signed in or not: the published workshops. */
const published: Access = () => ({ _status: { equals: 'published' } })

/**
 * A change to a workshop that reaches the public page needs `workshops:publish`. Without that
 * capability a holder of `workshops:update` saves drafts: Payload keeps a draft next to the
 * published workshop, and the site keeps showing the published one until somebody publishes.
 *
 * The admin panel asks the update access below with `_status: 'published'` to decide whether to
 * show the Publish button, which is why the access function looks at the status. The hook is the
 * rule itself. It also covers what the access function cannot see: an update that names no
 * status and is not a draft save writes to the published workshop, unpublishing is such an
 * update, and so is restoring an old version. Server code that overrides access is not checked.
 */
const onlyDraftsWithoutPublish: CollectionBeforeOperationHook = async ({
  args,
  operation,
  req,
}) => {
  if (operation !== 'update' && operation !== 'restoreVersion') return args
  const { data, draft, id, overrideAccess } = args as {
    data?: { _status?: unknown }
    draft?: boolean
    id?: number | string
    overrideAccess?: boolean
  }
  // The Local API sets this to true unless the caller says otherwise. REST and GraphQL leave it
  // out, and Payload then checks access.
  if (overrideAccess) return args
  if (draft === true && data?._status !== 'published') return args
  // A restore names a version, and the workshop is that version's parent.
  let workshop = id
  if (operation === 'restoreVersion' && id !== undefined) {
    const version = await req.payload
      .findVersionByID({
        collection: 'workshops',
        id: String(id),
        depth: 0,
        disableErrors: true,
        req,
      })
      .catch(() => null)
    // No such version: Payload answers that itself.
    if (!version) return args
    workshop = version.parent
  }
  // One workshop by id is judged in that workshop. An update of many at once (a `where`) needs
  // the capability everywhere, since it is not known here which workshops it will reach.
  const here = workshop === undefined ? undefined : { scope: { workshop } }
  // Somebody who may not update the workshop at all is refused by the access function, with
  // Payload's own message.
  const mayUpdate = await perms.has(req, 'workshops:update', here ?? { anyScope: true })
  if (!mayUpdate) return args
  if (!(await perms.has(req, 'workshops:publish', here))) {
    throw new APIError(
      'You can save changes to this workshop as a draft. Publishing them needs the capability workshops:publish.',
      403,
    )
  }
  return args
}

const update = perms.can('workshops:update')
const updateAndPublish = perms.allOf(update, perms.can('workshops:publish'))

export const Workshops: CollectionConfig = {
  slug: 'workshops',
  admin: {
    useAsTitle: 'title',
    defaultColumns: ['title', 'format', 'level', 'price', '_status'],
    group: 'Studio',
  },
  versions: { drafts: true },
  access: {
    ...perms.crud('workshops'),
    // The public reads published workshops. A holder of `workshops:read` also reads drafts: all
    // of them with a role held everywhere, and those of their own workshops with a grant.
    read: perms.anyOf(published, perms.can('workshops:read')),
    update: (args) =>
      (args.data as { _status?: unknown } | undefined)?._status === 'published'
        ? updateAndPublish(args)
        : update(args),
  },
  hooks: { beforeOperation: [onlyDraftsWithoutPublish] },
  defaultSort: 'title',
  fields: [
    { name: 'title', type: 'text', required: true },
    {
      name: 'slug',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      admin: { position: 'sidebar', description: 'Generated from the title when left empty.' },
      hooks: { beforeValidate: [formatSlug('title')] },
    },
    {
      name: 'summary',
      type: 'textarea',
      required: true,
      maxLength: 220,
      admin: { description: 'One or two sentences, shown on workshop cards.' },
    },
    { name: 'description', type: 'richText' },
    {
      type: 'row',
      fields: [
        {
          name: 'price',
          type: 'number',
          required: true,
          min: 0,
          admin: { description: 'Per seat, in euro cents (6500 = €65.00).' },
        },
        { name: 'capacity', type: 'number', required: true, min: 1, defaultValue: 8 },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'format',
          type: 'select',
          required: true,
          defaultValue: 'one-off',
          options: [...WORKSHOP_FORMATS],
        },
        {
          name: 'level',
          type: 'select',
          required: true,
          defaultValue: 'beginner',
          options: [...WORKSHOP_LEVELS],
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'duration',
          type: 'number',
          required: true,
          min: 15,
          admin: { description: 'Length of one session, in minutes.' },
        },
        {
          name: 'weeks',
          type: 'number',
          min: 1,
          admin: {
            description: 'Number of weekly sessions (courses only).',
            condition: (data) => data?.format === 'course',
          },
        },
      ],
    },
    { name: 'instructor', type: 'text' },
    {
      name: 'images',
      type: 'upload',
      relationTo: 'media',
      hasMany: true,
      admin: { description: 'The first image is used on cards.' },
    },
    {
      name: 'featured',
      type: 'checkbox',
      defaultValue: false,
      admin: { position: 'sidebar' },
    },
  ],
}
