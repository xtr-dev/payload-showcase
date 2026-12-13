import { redactProviderData } from '@xtr-dev/payload-billing'
import { backfillProductDescriptionText } from '@xtr-dev/payload-ecommerce'
import type { DataFromCollectionSlug, Payload, Where } from 'payload'

import type { Payment } from '@/payload-types'
import { FORMER_TRACKING_LINE, trackingLineNodes } from '@/seed/mailing'

import { TEMPLATES } from './mailing'

import { FORMER_STUDIO_CONTACT, STUDIO_ADDRESS_LINES } from './studioAddress'

const relId = (value: unknown): number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) return (value as { id: number }).id
  return typeof value === 'number' ? value : undefined
}

/** The payment statuses after which nobody pays the payment's invoice any more. */
const DEAD_PAYMENT: Payment['status'][] = ['failed', 'canceled']

/** Every document a query matches, read 100 at a time. */
const findAll = async <Slug extends 'payments' | 'users'>(
  payload: Payload,
  collection: Slug,
  where: Where,
): Promise<DataFromCollectionSlug<Slug>[]> => {
  const all: DataFromCollectionSlug<Slug>[] = []
  for (let page = 1; ; page++) {
    const { docs, hasNextPage } = await payload.find({
      collection,
      where,
      depth: 0,
      limit: 100,
      page,
      sort: 'id',
    })
    all.push(...(docs as DataFromCollectionSlug<Slug>[]))
    if (!hasNextPage) return all
  }
}

/**
 * Finishes the membership checkouts whose payment was declined or cancelled before the site
 * cleaned up after such a payment. Two things were left behind then, and each is put right
 * only where no other payment speaks against it:
 *
 * - **The invoice stayed open.** An open invoice of a failed or cancelled membership payment
 *   becomes `void`, unless another payment for the same invoice is still under way or went
 *   through.
 * - **The member stayed "pending payment".** A member who is pending on a plan, and whose
 *   payments for that plan have all failed or been cancelled, goes back to no membership. Only a
 *   member without an active membership was ever made pending, so no paid membership is lost.
 *   A payment made since the site stores what the member had before (`metadata.membershipBefore`)
 *   was cleaned up by the hook when it failed, so it leaves nothing for this function.
 *   A member who is pending without any payment for the plan was set so by an admin and is
 *   left alone, and so is one whose latest attempt is still open.
 *
 * Nothing matches in a database that is already right, so running it at every start writes
 * nothing after the first time. Returns how many invoices and members it changed.
 */
export const repairFailedMembershipCheckouts = async (
  payload: Payload,
): Promise<{ invoices: number; members: number }> => {
  const changed = { invoices: 0, members: 0 }

  const dead = await findAll(payload, 'payments', {
    and: [{ membershipPlan: { exists: true } }, { status: { in: DEAD_PAYMENT } }],
  })
  const invoiceIds = new Set(dead.map((payment) => relId(payment.invoice)).filter((id) => id))
  for (const invoiceId of invoiceIds) {
    const invoice = await payload.findByID({
      collection: 'invoices',
      id: invoiceId!,
      depth: 0,
      disableErrors: true,
    })
    if (invoice?.status !== 'open') continue
    const { totalDocs: alive } = await payload.count({
      collection: 'payments',
      where: { and: [{ invoice: { equals: invoiceId } }, { status: { not_in: DEAD_PAYMENT } }] },
    })
    if (alive > 0) continue
    await payload.update({ collection: 'invoices', id: invoice.id, data: { status: 'void' } })
    changed.invoices += 1
  }

  const pending = await findAll(payload, 'users', { membershipStatus: { equals: 'pending' } })
  for (const member of pending) {
    const planId = relId(member.membershipPlan)
    if (!planId) continue
    const attempts = await findAll(payload, 'payments', {
      and: [{ member: { equals: member.id } }, { membershipPlan: { equals: planId } }],
    })
    if (attempts.length === 0) continue
    if (!attempts.every((payment) => DEAD_PAYMENT.includes(payment.status))) continue
    await payload.update({
      collection: 'users',
      id: member.id,
      data: { membershipPlan: null, membershipStatus: 'none' },
    })
    changed.members += 1
  }
  return changed
}

type LexicalNode = { type?: string; text?: string; children?: LexicalNode[] }

/**
 * Replaces the tracking line of the stored "order shipped" email template with the one that
 * links the tracking number, when the template still has the line the seed used to write
 * (`FORMER_TRACKING_LINE`): a list item whose only content is that text. Returns 1 when it
 * changed the template and 0 otherwise, which is also the answer for a template that already
 * has the link, that an editor rewrote, or that does not exist.
 */
const linkTrackingNumberInShippedTemplate = async (payload: Payload): Promise<number> => {
  const { docs } = await payload.find({
    collection: 'email-templates',
    where: { slug: { equals: TEMPLATES.orderShipped } },
    limit: 1,
    depth: 0,
  })
  const template = docs[0]
  if (!template?.content) return 0
  const content = structuredClone(template.content) as { root: LexicalNode }
  let replaced = false
  const visit = (node: LexicalNode): void => {
    const only = node.children?.length === 1 ? node.children[0] : undefined
    if (node.type === 'listitem' && only?.type === 'text' && only.text === FORMER_TRACKING_LINE) {
      node.children = trackingLineNodes()
      replaced = true
      return
    }
    node.children?.forEach(visit)
  }
  visit(content.root)
  if (!replaced) return 0
  await payload.update({
    collection: 'email-templates',
    id: template.id,
    data: {
      content: content as typeof template.content,
      // The preview in the admin panel renders the template with these; without an address
      // for the carrier it would show the number as text.
      sampleVariables: {
        ...((template.sampleVariables as Record<string, unknown> | null) ?? {}),
        trackingUrl: 'https://parcels.example/track/3SKILN0042',
      },
    },
  })
  return 1
}

/**
 * Brings the rows of a database that an earlier version of the site filled up to what this
 * version expects. It runs at every start (src/seed/onInit.ts) and only matters for a database
 * that was kept across an upgrade: a freshly seeded one already has all of it, and then no step
 * writes anything.
 *
 * The Docker image adds a new optional column to a kept database before the server starts
 * (docker/prepare-data.mjs), but it cannot fill it. The steps here do, each the way its plugin's
 * upgrade guide describes:
 *
 * - **Product search (ecommerce 0.7).** The shop searches a product's description through
 *   `descriptionText`, which the plugin writes when a product is saved. Products saved before
 *   the upgrade have none and would only be found by title and SKU, so the plugin's backfill
 *   fills it. It writes straight to the database, runs no hooks and skips products that are
 *   already right.
 * - **Payment data (billing 0.14).** `providerData` no longer holds a payment's return token or
 *   a Stripe client secret, but payments stored before the upgrade still do. Each of those is
 *   saved once without them. The save runs the payments hooks; the status does not change, so
 *   no booking, membership or invoice is touched.
 * - **Studio address.** The site settings of an earlier version gave the fictional studio a real
 *   street, a postcode in use and a phone number. Where the settings still hold exactly those
 *   seeded values, the address becomes the one in ./studioAddress.ts and the phone number is
 *   removed. An address or number that an admin typed in is left alone.
 * - **Failed membership payments.** Since the site voids the invoice of a declined or cancelled
 *   membership payment and takes the member out of "pending payment" (`syncPurchase` in
 *   src/plugins/billing.ts), nothing is left behind. A payment that failed before that left
 *   its invoice open and the member pending for good. `repairFailedMembershipCheckouts` does
 *   for those what the hook does today.
 * - **Tracking link in the "order shipped" email.** The seeded template printed the tracking
 *   number as text. Where the stored template still has exactly that line, it becomes the line
 *   that links the number to the carrier's page. A line an editor changed is left alone; the
 *   email then keeps saying what the editor wrote.
 *
 * Returns how many rows each step changed. A failure is logged and does not stop the server:
 * the site works without any of the steps, with a weaker search and the old payment rows and
 * settings as they were.
 */
export const upgradeKeptData = async (
  payload: Payload,
): Promise<{
  products: number
  payments: number
  settings: number
  invoices: number
  members: number
  templates: number
}> => {
  const changed = { products: 0, payments: 0, settings: 0, invoices: 0, members: 0, templates: 0 }
  try {
    changed.products = (await backfillProductDescriptionText(payload)).updated
  } catch (error) {
    payload.logger.error({ err: error, msg: 'Could not fill descriptionText for stored products' })
  }
  try {
    for (let page = 1; ; page++) {
      const { docs, hasNextPage } = await payload.find({
        collection: 'payments',
        depth: 0,
        limit: 100,
        page,
        sort: 'id',
      })
      for (const payment of docs) {
        const cleaned = redactProviderData(payment.providerData, payment)
        if (JSON.stringify(cleaned) === JSON.stringify(payment.providerData)) continue
        await payload.update({
          collection: 'payments',
          id: payment.id,
          data: { providerData: cleaned },
        })
        changed.payments += 1
      }
      if (!hasNextPage) break
    }
  } catch (error) {
    payload.logger.error({ err: error, msg: 'Could not clean the provider data of old payments' })
  }
  try {
    const { contact } = await payload.findGlobal({ slug: 'site-settings', depth: 0 })
    const formerAddress = contact?.address === FORMER_STUDIO_CONTACT.address
    const formerPhone = contact?.phone === FORMER_STUDIO_CONTACT.phone
    if (formerAddress || formerPhone) {
      await payload.updateGlobal({
        slug: 'site-settings',
        data: {
          contact: {
            ...contact,
            ...(formerAddress ? { address: STUDIO_ADDRESS_LINES } : {}),
            ...(formerPhone ? { phone: null } : {}),
          },
        },
      })
      changed.settings = 1
    }
  } catch (error) {
    payload.logger.error({ err: error, msg: 'Could not replace the former studio address' })
  }
  try {
    Object.assign(changed, await repairFailedMembershipCheckouts(payload))
  } catch (error) {
    payload.logger.error({
      err: error,
      msg: 'Could not repair the memberships left pending by failed payments',
    })
  }
  try {
    changed.templates = await linkTrackingNumberInShippedTemplate(payload)
    if (changed.templates > 0) {
      payload.logger.info(
        'Data from an earlier version: the "order shipped" email template now links the ' +
          'tracking number to the carrier’s page.',
      )
    }
  } catch (error) {
    payload.logger.error({
      err: error,
      msg: 'Could not add the tracking link to the "order shipped" email template',
    })
  }
  if (changed.invoices > 0 || changed.members > 0) {
    payload.logger.info(
      `Data from an earlier version: voided ${changed.invoices} open invoice(s) of failed ` +
        `membership payments and took ${changed.members} member(s) out of "pending payment".`,
    )
  }
  if (changed.products > 0 || changed.payments > 0 || changed.settings > 0) {
    payload.logger.info(
      `Data from an earlier version: filled the search text of ${changed.products} product(s), ` +
        `removed the return token from the provider data of ${changed.payments} payment(s), ` +
        `replaced the former studio address in ${changed.settings} settings document(s).`,
    )
  }
  return changed
}
