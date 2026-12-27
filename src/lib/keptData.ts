import {
  linkRecordedPayments,
  redactProviderData,
  repairUnreadableInvoiceFigures,
  trimInvoiceNumbers,
} from '@xtr-dev/payload-billing'
import { backfillOrderLedger, backfillProductDescriptionText } from '@xtr-dev/payload-ecommerce'
import type { DataFromCollectionSlug, Payload, Where } from 'payload'

import type { Payment } from '@/payload-types'
import { FORMER_TOWN_TEXTS, HERO_EYEBROW } from '@/seed/core'
import { FORMER_TRACKING_LINE, orderRefundedTemplate, trackingLineNodes } from '@/seed/mailing'
import { PHOTOS } from '@/seed/photos'

import { TEMPLATES } from './mailing'
import { detachAccountCarts } from './shop'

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

/**
 * Voids the open first invoice of each membership that ended because its first payment failed
 * or was cancelled. Since payload-subscriptions 0.3 the plugin voids that invoice itself when
 * the first payment fails; a membership that ended that way before the upgrade kept an open
 * invoice that nobody will collect, and the account page would list it as unpaid.
 *
 * Such a membership is a `canceled` subscription with no payment that ever went through. A
 * cancelled membership that was paid for at some point is left alone: an open invoice of it is
 * a renewal, which the upgrade guide does not ask to void. Nothing matches in a database that is
 * already right, so a second run writes nothing. Returns how many invoices it voided.
 */
export const voidAbandonedFirstInvoices = async (payload: Payload): Promise<number> => {
  let voided = 0
  const { docs: ended } = await payload.find({
    collection: 'subscriptions',
    where: { status: { equals: 'canceled' } },
    depth: 0,
    pagination: false,
    overrideAccess: true,
  })
  for (const subscription of ended) {
    const { totalDocs: paid } = await payload.count({
      collection: 'payments',
      where: {
        and: [
          { subscription: { equals: subscription.id } },
          { status: { in: ['succeeded', 'refunded', 'partially_refunded'] } },
        ],
      },
      overrideAccess: true,
    })
    if (paid > 0) continue
    const { docs: open } = await payload.find({
      collection: 'invoices',
      where: {
        and: [{ subscription: { equals: subscription.id } }, { status: { equals: 'open' } }],
      },
      depth: 0,
      pagination: false,
      overrideAccess: true,
    })
    for (const invoice of open) {
      await payload.update({
        collection: 'invoices',
        id: invoice.id,
        data: { status: 'void' },
        overrideAccess: true,
      })
      voided += 1
    }
  }
  return voided
}

/**
 * Adds the "order refunded" email template to a database seeded before it existed. Returns 1
 * when it added the template and 0 when there already is one with its slug, also one an editor
 * changed.
 */
const addRefundedTemplate = async (payload: Payload): Promise<number> => {
  const { totalDocs } = await payload.count({
    collection: 'email-templates',
    where: { slug: { equals: TEMPLATES.orderRefunded } },
  })
  if (totalDocs > 0) return 0
  await payload.create({
    collection: 'email-templates',
    data: orderRefundedTemplate(),
    overrideAccess: true,
  })
  return 1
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
 * Takes the town out of the two seeded texts that named it: the line above the homepage's
 * heading, and the alt text of the dune photo.
 *
 * The fictional studio is no longer placed in a real town (see `HERO_EYEBROW` in
 * src/seed/core.ts). Both texts are stored in documents an editor can change, the `home` global
 * and the media collection, so a database kept from an earlier version still has them. Each is
 * replaced only where it is still exactly what the seed wrote; a line or an alt text that an
 * editor changed is their own and stays, town or not.
 *
 * The photo's file keeps the name it was uploaded under, which has the town in it. A file name
 * is in the address of the image and not in anything a visitor reads, and renaming a stored
 * upload means renaming its files and its sized copies on the volume as well.
 *
 * Returns how many documents were changed, so a second run returns 0.
 */
export const removeTownFromSeededTexts = async (payload: Payload): Promise<number> => {
  let changed = 0
  const home = await payload.findGlobal({ slug: 'home', depth: 0 })
  if (home.hero?.eyebrow === FORMER_TOWN_TEXTS.heroEyebrow) {
    await payload.updateGlobal({
      slug: 'home',
      depth: 0,
      data: { hero: { ...home.hero, eyebrow: HERO_EYEBROW } },
    })
    changed += 1
  }
  const { docs } = await payload.find({
    collection: 'media',
    where: { alt: { equals: FORMER_TOWN_TEXTS.dunesAlt } },
    depth: 0,
    limit: 100,
  })
  for (const photo of docs) {
    await payload.update({
      collection: 'media',
      id: photo.id,
      depth: 0,
      data: { alt: PHOTOS.aboutDunes.alt },
    })
    changed += 1
  }
  return changed
}

/**
 * The streets the footer of an email has named: the first one is a real street in Zandvoort that
 * the earliest versions used, the second the invented one that replaced it.
 */
const FORMER_FOOTER_ADDRESSES = [
  'Strandweg 12, Zandvoort aan Zee',
  'Botenloodsweg 12, Zandvoort aan Zee',
] as const

/**
 * The footer line with the studio's address and contact email, exactly as src/lib/emailLayout.ts
 * rendered it into the HTML and into the plain text of an email, once per former address. Each
 * ends where the next line of the footer starts, so removing one leaves no empty line behind.
 */
const FORMER_FOOTER_LINES = FORMER_FOOTER_ADDRESSES.flatMap((address) => [
  `        Kiln &amp; Co. · ${address} · <a href="mailto:hello@kiln.test" style="color:#5b4637;">hello@kiln.test</a><br>\n`,
  `Kiln & Co. · ${address} · hello@kiln.test\n`,
])

/**
 * Takes the line with the studio's address and contact email out of the footer of stored mail.
 *
 * The site no longer shows an address or a contact email for the fictional studio, and the email
 * layout no longer prints them. Mail that was rendered before that keeps its text: the rows of
 * `emails` (queued and sent mail) and `mail-outbox` (captured mail, which the demo mailbox
 * shows) hold the whole rendered message, footer included. Only the exact line the layout wrote
 * is removed; the rest of a message, and a message without that line, is left as it is.
 *
 * It writes straight to the database, as `pointStoredLinksAtSite` does: the mailing plugin's
 * hooks, which would render or queue a mail again, do not run, and a mail keeps its date.
 * Returns how many stored messages were changed, so a second run returns 0.
 */
export const removeStudioContactFromStoredMail = async (payload: Payload): Promise<number> => {
  const strip = (value: string): string =>
    FORMER_FOOTER_LINES.reduce((text, line) => text.replaceAll(line, ''), value)
  let changed = 0
  for (const collection of ['emails', 'mail-outbox'] as const) {
    for (let page = 1; ; page++) {
      const { docs, hasNextPage } = await payload.find({
        collection,
        depth: 0,
        limit: 100,
        page,
        sort: 'id',
      })
      for (const doc of docs) {
        const data: Record<string, unknown> = {}
        for (const field of ['html', 'text'] as const) {
          const value = doc[field]
          if (typeof value === 'string' && strip(value) !== value) data[field] = strip(value)
        }
        if (Object.keys(data).length === 0) continue
        // The database adapter stamps a row it updates. The mail did not change for its reader
        // in any way that matters to its date, which the admin panel sorts and filters on.
        data.updatedAt = doc.updatedAt
        await payload.db.updateOne({ collection, id: doc.id, data })
        changed += 1
      }
      if (!hasNextPage) break
    }
  }
  return changed
}

/**
 * Brings the stored titles of permission grants up to date. The plugin writes a grant's `title`
 * ("<holder> in <scope>") in its `beforeChange` hook, so a grant gets a new title only when it
 * is saved. Two kinds of stored grant are saved once, with no data:
 *
 * - a grant without a title, stored before permissions 0.2, as the plugin's upgrade guide does;
 * - a grant whose holder is a user and whose title still starts with that user's email address.
 *   Users were titled by email until the users collection switched `useAsTitle` to `name`, and
 *   the save gives such a grant "Noor Hendriks in Glaze Lab" in place of
 *   "noor@kiln.test in Glaze Lab".
 *
 * The save changes nothing else about the grant. Trashed grants are included. A user whose name
 * is their email address is skipped, because saving cannot change that title. Returns how many
 * grants were saved, so a second run returns 0.
 */
export const titleStoredGrants = async (payload: Payload): Promise<number> => {
  const { docs: grants } = await payload.find({
    collection: 'permission-grants',
    depth: 0,
    pagination: false,
    trash: true,
  })
  const userIds = [
    ...new Set(
      grants
        .filter((grant) => grant.holder?.relationTo === 'users')
        .map((grant) => relationId(grant.holder.value)),
    ),
  ]
  const users = userIds.length
    ? (
        await payload.find({
          collection: 'users',
          depth: 0,
          pagination: false,
          overrideAccess: true,
          where: { id: { in: userIds } },
          select: { name: true, email: true },
        })
      ).docs
    : []
  const emailTitled = new Map(
    users.filter((user) => user.name !== user.email).map((user) => [user.id, user.email]),
  )
  const stale = grants.filter((grant) => {
    if (!grant.title) return true
    if (grant.holder?.relationTo !== 'users') return false
    const email = emailTitled.get(relationId(grant.holder.value))
    return email !== undefined && grant.title.startsWith(`${email} in `)
  })
  for (const grant of stale) {
    await payload.update({
      collection: 'permission-grants',
      id: grant.id,
      data: {},
      depth: 0,
      trash: true,
    })
  }
  return stale.length
}

const relationId = (value: number | { id: number }): number =>
  typeof value === 'object' ? value.id : value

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
 * - **Order payment ledger (ecommerce 0.15).** Orders record what their payments paid and
 *   refunded in `amountPaid`, `amountRefunded` and `amountDue`. Orders placed before the
 *   upgrade have none of them, so the order page and the refund email would have nothing to
 *   read. `backfillOrderLedger` sums each order's billing payments and refunds into them. It
 *   writes straight to the database, runs no hooks and skips orders that are already right.
 *   Kiln has always stored money in integer cents, so the plugin's `convertMoneyToCents` is
 *   not needed and must not run: it would multiply every amount by 100.
 * - **First invoices of memberships that never started (subscriptions 0.3).** The plugin now
 *   voids the first invoice when the first payment fails. `voidAbandonedFirstInvoices` does
 *   the same for memberships that ended that way before.
 * - **Payment data (billing 0.14).** `providerData` no longer holds a payment's return token or
 *   a Stripe client secret, but payments stored before the upgrade still do. Each of those is
 *   saved once without them. The save runs the payments hooks; the status does not change, so
 *   no booking, membership or invoice is touched.
 * - **Studio address and contact email in stored mail.** Until the studio stopped giving an
 *   address, the footer of every email named a street and a contact email address. Mail is
 *   stored as it was rendered, so the demo mailbox of a kept database would go on showing both.
 *   `removeStudioContactFromStoredMail` takes exactly that footer line out of the stored and
 *   captured mail. The site settings had the same details in a `contact` group, which no longer
 *   exists; the Docker image drops its columns before the server starts
 *   (docker/prepare-data.mjs).
 * - **The town in the homepage's texts.** The line above the homepage's heading and the alt
 *   text of the dune photo named a real town. `removeTownFromSeededTexts` replaces both where
 *   they are still the seeded texts.
 * - **Failed membership payments.** Since the site voids the invoice of a declined or cancelled
 *   membership payment and takes the member out of "pending payment" (`syncPurchase` in
 *   src/plugins/billing.ts), nothing is left behind. A payment that failed before that left
 *   its invoice open and the member pending for good. `repairFailedMembershipCheckouts` does
 *   for those what the hook does today.
 * - **Member carts on a visitor cookie.** Checkout before carts followed the account wrote the
 *   signed-in member into the browser's cart, so the cart named both. A later guest of that
 *   browser would get the member's cart. `detachAccountCarts` takes such carts off the cookie;
 *   the member still finds theirs through the account.
 * - **Invoices and payments (billing 0.17).** The plugin's three upgrade steps, in the order its
 *   upgrade guide runs them: `repairUnreadableInvoiceFigures` writes 0 into an invoice's tax or
 *   discount that 0.16 stored empty or as "not a number", `trimInvoiceNumbers` takes the white
 *   space off invoice numbers that were stored with it, and `linkRecordedPayments` points a
 *   payment at the invoice that records it where 0.16 left that out. Each writes straight to
 *   the database, runs no hooks and changes no total. The trimmed numbers have to be in place
 *   before requests are served, which is why they run here. The plugin warns about pending
 *   steps when it starts, which is before this runs, so the first start after the upgrade logs
 *   those warnings once and then this function's line that they were done.
 * - **Tracking link in the "order shipped" email.** The seeded template printed the tracking
 *   number as text. Where the stored template still has exactly that line, it becomes the line
 *   that links the number to the carrier's page. A line an editor changed is left alone; the
 *   email then keeps saying what the editor wrote.
 * - **The "order refunded" email template.** A payment that arrives for a cancelled order is
 *   refunded and the customer is told by email, from a template the seed adds. A database seeded
 *   before the template existed gets it here; `templates` counts it with the tracking link.
 * - **Grant titles (permissions 0.2).** Grants have a stored `title`, which the plugin writes on
 *   save. `titleStoredGrants` saves each grant that has none once, as the plugin's upgrade
 *   guide does; the Docker image has added the column by then. It also saves once each grant
 *   still titled by its holder's email address, from before users were titled by name.
 *
 * Returns how many rows each step changed. A failure is logged and does not stop the server:
 * the site works without any of the steps, with a weaker search and the old payment rows and
 * stored mail as they were.
 */
export const upgradeKeptData = async (
  payload: Payload,
): Promise<{
  products: number
  orders: number
  payments: number
  mail: number
  texts: number
  invoices: number
  members: number
  templates: number
  invoiceFigures: number
  invoiceNumbers: number
  paymentLinks: number
  carts: number
  grants: number
  subscriptionInvoices: number
}> => {
  const changed = {
    products: 0,
    orders: 0,
    payments: 0,
    mail: 0,
    texts: 0,
    invoices: 0,
    members: 0,
    templates: 0,
    invoiceFigures: 0,
    invoiceNumbers: 0,
    paymentLinks: 0,
    carts: 0,
    grants: 0,
    subscriptionInvoices: 0,
  }
  try {
    changed.invoiceFigures = await repairUnreadableInvoiceFigures.run(payload)
    changed.invoiceNumbers = await trimInvoiceNumbers.run(payload)
    changed.paymentLinks = await linkRecordedPayments.run(payload)
    if (changed.invoiceFigures > 0 || changed.invoiceNumbers > 0 || changed.paymentLinks > 0) {
      payload.logger.info(
        `Data from an earlier version: wrote 0 into the empty or unreadable tax or discount of ` +
          `${changed.invoiceFigures} invoice(s), trimmed the number of ${changed.invoiceNumbers} ` +
          `invoice(s) and linked ${changed.paymentLinks} payment(s) to the invoice that records it.`,
      )
    }
  } catch (error) {
    payload.logger.error({
      err: error,
      msg: 'Could not run the upgrade steps of the billing plugin',
    })
  }
  try {
    changed.products = (await backfillProductDescriptionText(payload)).updated
  } catch (error) {
    payload.logger.error({ err: error, msg: 'Could not fill descriptionText for stored products' })
  }
  try {
    changed.orders = (await backfillOrderLedger(payload)).updated
    if (changed.orders > 0) {
      payload.logger.info(
        `Data from an earlier version: filled the payment ledger of ${changed.orders} order(s).`,
      )
    }
  } catch (error) {
    payload.logger.error({ err: error, msg: 'Could not fill the payment ledger of stored orders' })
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
    changed.mail = await removeStudioContactFromStoredMail(payload)
  } catch (error) {
    payload.logger.error({
      err: error,
      msg: 'Could not remove the studio address from the footer of stored mail',
    })
  }
  try {
    changed.texts = await removeTownFromSeededTexts(payload)
    if (changed.texts > 0) {
      payload.logger.info(
        `Data from an earlier version: took the name of the town out of ${changed.texts} seeded text(s) on the homepage.`,
      )
    }
  } catch (error) {
    payload.logger.error({
      err: error,
      msg: 'Could not take the name of the town out of the seeded homepage texts',
    })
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
  try {
    const added = await addRefundedTemplate(payload)
    changed.templates += added
    if (added > 0) {
      payload.logger.info(
        'Data from an earlier version: added the "order refunded" email template, which tells ' +
          'a customer their late payment for a cancelled order was refunded.',
      )
    }
  } catch (error) {
    payload.logger.error({ err: error, msg: 'Could not add the "order refunded" email template' })
  }
  try {
    changed.carts = await detachAccountCarts(payload)
    if (changed.carts > 0) {
      payload.logger.info(
        `Data from an earlier version: took ${changed.carts} member cart(s) off the visitor ` +
          'cookie of the browser they were filled in.',
      )
    }
  } catch (error) {
    payload.logger.error({ err: error, msg: 'Could not take member carts off visitor cookies' })
  }
  try {
    changed.grants = await titleStoredGrants(payload)
    if (changed.grants > 0) {
      payload.logger.info(
        `Data from an earlier version: gave ${changed.grants} permission grant(s) a new title.`,
      )
    }
  } catch (error) {
    payload.logger.error({ err: error, msg: 'Could not give the stored permission grants a title' })
  }
  try {
    changed.subscriptionInvoices = await voidAbandonedFirstInvoices(payload)
    if (changed.subscriptionInvoices > 0) {
      payload.logger.info(
        `Data from an earlier version: voided ${changed.subscriptionInvoices} open first ` +
          'invoice(s) of memberships whose first payment failed.',
      )
    }
  } catch (error) {
    payload.logger.error({
      err: error,
      msg: 'Could not void the open first invoices of memberships that never started',
    })
  }
  if (changed.invoices > 0 || changed.members > 0) {
    payload.logger.info(
      `Data from an earlier version: voided ${changed.invoices} open invoice(s) of failed ` +
        `membership payments and took ${changed.members} member(s) out of "pending payment".`,
    )
  }
  if (changed.products > 0 || changed.payments > 0 || changed.mail > 0) {
    payload.logger.info(
      `Data from an earlier version: filled the search text of ${changed.products} product(s), ` +
        `removed the return token from the provider data of ${changed.payments} payment(s), ` +
        `removed the studio address and contact email from the footer of ${changed.mail} stored email(s).`,
    )
  }
  return changed
}
