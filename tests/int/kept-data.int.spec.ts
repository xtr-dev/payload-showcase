import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { repairFailedMembershipCheckouts, upgradeKeptData } from '@/lib/keptData'
import { getShopProducts } from '@/lib/shop'
import type { Payment, User } from '@/payload-types'
import { SKIP_BILLING_SYNC, VAT_CATEGORY } from '@/plugins/billing'
import { FORMER_TRACKING_LINE } from '@/seed/mailing'
import { seed } from '@/seed'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * What the plugin upgrades to ecommerce 0.7 and billing 0.14 need of the stored data: the seed
 * leaves it in the new form, and a database kept from an earlier version is brought there when
 * the server starts.
 */

let t: TestPayload
let payload: Payload

/** Runs SQL on the test database, past Payload: this is how an older version left its rows. */
const sql = async (statement: string, args: unknown[] = []): Promise<void> => {
  const { client } = payload.db as unknown as {
    client: { execute: (query: { sql: string; args: unknown[] }) => Promise<unknown> }
  }
  await client.execute({ sql: statement, args })
}

const titles = async (search: string): Promise<string[]> =>
  (await getShopProducts(payload, { search })).map((product) => product.title)

beforeAll(async () => {
  t = await getTestPayload()
  payload = t.payload
  await seed(payload)
})

afterAll(async () => {
  await t?.cleanup()
})

describe('the seeded data after the plugin upgrades', () => {
  it('has the search text of every product, so the shop finds a word from a description', async () => {
    const { docs } = await payload.find({ collection: 'products', limit: 100 })
    expect(docs.length).toBeGreaterThan(5)
    for (const product of docs) {
      expect(product.descriptionText, product.title).toBeTruthy()
    }
    // "ramen" is in the bowl's description and nowhere in a title, summary or SKU.
    expect(await titles('ramen')).toEqual(['Breakfast bowl'])
    expect(await titles('RAMEN')).toEqual(['Breakfast bowl'])
    expect(await titles('dishwasher')).toEqual(['Speckled mug', 'Breakfast bowl'])
    // Title and SKU are searched as before.
    expect(await titles('vase')).toEqual(['Kiln-door vase'])
    expect(await titles('KC-TOOLS')).toEqual(['Trimming tool set'])
    // The rich text's structure is not text, and a draft is not for sale.
    expect(await titles('paragraph')).toEqual([])
    expect(await titles('children')).toEqual([])
    expect(await titles('Draft products')).toEqual([])
    expect(await titles('no such thing')).toEqual([])
  })

  it('has no return token in the provider data of a payment, and nothing to bring up to date', async () => {
    const { docs } = await payload.find({ collection: 'payments', limit: 100 })
    expect(docs.length).toBeGreaterThan(3)
    for (const payment of docs) {
      expect(payment.returnToken).toBeTruthy()
      expect(JSON.stringify(payment.providerData ?? null)).not.toContain(payment.returnToken)
      expect(JSON.stringify(payment.providerData ?? null)).not.toContain('client_secret')
    }
    expect(await upgradeKeptData(payload)).toEqual({
      products: 0,
      orders: 0,
      subscriptionInvoices: 0,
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
    })
  })
})

describe('a database kept from before the upgrades', () => {
  it('gets the upgrade steps of billing 0.17 at the next start', async () => {
    // Billing 0.16 stored a number as it was typed, white space included, and an empty tax
    // amount when a request sent `taxAmount: null`.
    const { docs } = await payload.find({ collection: 'invoices', limit: 2, sort: 'id', depth: 0 })
    const [padded, empty] = docs
    await sql('UPDATE invoices SET number = ? WHERE id = ?', [`${padded.number} `, padded.id])
    await sql('UPDATE invoices SET tax_amount = NULL WHERE id = ?', [empty.id])

    expect(await upgradeKeptData(payload)).toMatchObject({
      invoiceFigures: 1,
      invoiceNumbers: 1,
      paymentLinks: 0,
      carts: 0,
      grants: 0,
    })
    const after = await payload.find({ collection: 'invoices', limit: 2, sort: 'id', depth: 0 })
    expect(after.docs[0].number).toBe(padded.number)
    expect(after.docs[1].taxAmount).toBe(0)
    expect(after.docs[1].amount).toBe(empty.amount)
    expect(await upgradeKeptData(payload)).toMatchObject({
      invoiceFigures: 0,
      invoiceNumbers: 0,
      paymentLinks: 0,
      carts: 0,
      grants: 0,
    })
  })

  it('gets its product search text and clean payment data at the next start', async () => {
    // Ecommerce 0.6 had no `description_text`; the Docker image adds the column, empty.
    await sql('UPDATE products SET description_text = NULL')
    expect(await titles('ramen')).toEqual([])
    expect(await titles('bowl')).toEqual(['Breakfast bowl'])

    // Billing 0.12 kept a copy of the payment, return token included, in the test provider's
    // provider data, and a Stripe PaymentIntent with its client secret.
    const { docs } = await payload.find({ collection: 'payments', limit: 2, sort: 'id', depth: 0 })
    const [first, second] = docs
    await sql('UPDATE payments SET provider_data = ? WHERE id = ?', [
      JSON.stringify({
        raw: { id: 'test_pay_1', returnToken: first.returnToken, status: 'succeeded' },
        redirectUrl: `/checkout/return?t=${first.returnToken}`,
      }),
      first.id,
    ])
    await sql("UPDATE payments SET provider = 'stripe', provider_data = ? WHERE id = ?", [
      JSON.stringify({
        raw: { id: 'pi_1', client_secret: 'pi_1_secret_abc', status: 'succeeded' },
      }),
      second.id,
    ])
    const before = await payload.findByID({ collection: 'payments', id: first.id })
    expect(JSON.stringify(before.providerData)).toContain(first.returnToken)

    expect(await upgradeKeptData(payload)).toMatchObject({ products: 7, payments: 2, mail: 0 })

    expect(await titles('ramen')).toEqual(['Breakfast bowl'])
    const cleaned = await payload.find({ collection: 'payments', limit: 2, sort: 'id', depth: 0 })
    expect(JSON.stringify(cleaned.docs.map((p) => p.providerData))).not.toContain(first.returnToken)
    expect(JSON.stringify(cleaned.docs.map((p) => p.providerData))).not.toContain('pi_1_secret')
    expect(cleaned.docs[0].providerData).toMatchObject({
      redirectUrl: '/checkout/return?t={returnToken}',
    })
    // The payment itself is as it was: token, status, and what it paid for.
    expect(cleaned.docs[0]).toMatchObject({
      returnToken: first.returnToken,
      status: first.status,
      booking: first.booking,
    })

    // Nothing is left for a second start.
    expect(await upgradeKeptData(payload)).toEqual({
      products: 0,
      orders: 0,
      subscriptionInvoices: 0,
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
    })
  })
})

describe('memberships left pending by a payment that failed before the site cleaned up', () => {
  let n = 0
  const newMember = (): Promise<User> =>
    payload.create({
      collection: 'users',
      data: {
        name: 'Kept Member',
        email: `kept-${++n}@kiln.test`,
        password: 'kept-password',
        role: 'member',
      },
    })

  /**
   * Starts a membership checkout the way the site did before memberships were subscriptions:
   * the member becomes pending on the plan, and an open invoice gets a payment that names the
   * plan. Returns the payment.
   */
  const startCheckout = async (member: User): Promise<Payment> => {
    const { docs: plans } = await payload.find({ collection: 'membership-plans', limit: 1 })
    const plan = plans[0]
    const fresh = await payload.findByID({ collection: 'users', id: member.id, depth: 0 })
    if (fresh.membershipStatus !== 'active') {
      await payload.update({
        collection: 'users',
        id: member.id,
        data: { membershipPlan: plan.id, membershipStatus: 'pending' },
      })
    }
    const invoice = await payload.create({
      collection: 'invoices',
      data: {
        customer: member.id,
        currency: 'EUR',
        status: 'open',
        pricesIncludeTax: true,
        items: [
          {
            description: `${plan.name} membership`,
            quantity: 1,
            unitAmount: plan.price,
            taxCategory: VAT_CATEGORY,
          },
        ],
      },
    })
    const payment = await payload.create({
      collection: 'payments',
      depth: 0,
      data: {
        provider: 'test',
        status: 'pending',
        amount: invoice.amount ?? plan.price,
        currency: 'EUR',
        description: `${plan.name} membership`,
        invoice: invoice.id,
        member: member.id,
        membershipPlan: plan.id,
        redirectUrl: '/checkout/return?t={returnToken}',
        metadata: {
          invoice: invoice.number,
          membershipBefore: {
            plan: (fresh.membershipPlan as number | null) ?? null,
            status: fresh.membershipStatus ?? 'none',
          },
        },
      },
    })
    await payload.update({ collection: 'invoices', id: invoice.id, data: { payment: payment.id } })
    return payment
  }

  /**
   * Ends a payment the way the earlier version did: the status changes and nothing follows.
   * The payment has no `membershipBefore` either, which that version did not store.
   */
  const failAsBefore = (payment: Payment, status: 'failed' | 'canceled') =>
    payload.update({
      collection: 'payments',
      id: payment.id,
      data: { status, metadata: { invoice: (payment.metadata as { invoice: string }).invoice } },
      context: { [SKIP_BILLING_SYNC]: true },
      depth: 0,
    })

  const invoiceStatus = async (payment: Payment) =>
    (await payload.findByID({ collection: 'invoices', id: payment.invoice as number, depth: 0 }))
      .status

  const membership = async (member: User) => {
    const { membershipStatus, membershipPlan } = await payload.findByID({
      collection: 'users',
      id: member.id,
      depth: 0,
    })
    return { membershipStatus, membershipPlan: membershipPlan ?? null }
  }

  it('voids the open invoices and takes the member out of pending', async () => {
    const member = await newMember()
    const declined = await failAsBefore(await startCheckout(member), 'failed')
    const cancelled = await failAsBefore(await startCheckout(member), 'canceled')
    // What the earlier version left: two open invoices and a member who is pending for good.
    expect(await invoiceStatus(declined)).toBe('open')
    expect(await invoiceStatus(cancelled)).toBe('open')
    expect(await membership(member)).toMatchObject({ membershipStatus: 'pending' })

    expect(await upgradeKeptData(payload)).toMatchObject({ invoices: 2, members: 1 })

    expect(await invoiceStatus(declined)).toBe('void')
    expect(await invoiceStatus(cancelled)).toBe('void')
    expect(await membership(member)).toEqual({ membershipStatus: 'none', membershipPlan: null })
    // The payments are the record of what happened and stay as they were.
    const after = await payload.findByID({ collection: 'payments', id: declined.id, depth: 0 })
    expect(after.status).toBe('failed')

    // Nothing is left for a second start.
    expect(await repairFailedMembershipCheckouts(payload)).toEqual({ invoices: 0, members: 0 })
  })

  it('leaves a member whose latest attempt is still open, and that attempt’s invoice', async () => {
    const member = await newMember()
    const declined = await failAsBefore(await startCheckout(member), 'failed')
    const open = await startCheckout(member)

    expect(await repairFailedMembershipCheckouts(payload)).toEqual({ invoices: 1, members: 0 })

    expect(await invoiceStatus(declined)).toBe('void')
    expect(await invoiceStatus(open)).toBe('open')
    expect(await membership(member)).toMatchObject({ membershipStatus: 'pending' })
  })

  it('leaves a member an admin set to pending, who has no payment', async () => {
    const member = await newMember()
    const { docs: plans } = await payload.find({ collection: 'membership-plans', limit: 1 })
    await payload.update({
      collection: 'users',
      id: member.id,
      data: { membershipPlan: plans[0].id, membershipStatus: 'pending' },
    })

    expect(await repairFailedMembershipCheckouts(payload)).toEqual({ invoices: 0, members: 0 })
    expect(await membership(member)).toEqual({
      membershipStatus: 'pending',
      membershipPlan: plans[0].id,
    })
  })

  it('leaves the membership of a member who paid after a failed attempt', async () => {
    const member = await newMember()
    const declined = await failAsBefore(await startCheckout(member), 'failed')
    const paid = await startCheckout(member)
    await payload.update({ collection: 'payments', id: paid.id, data: { status: 'succeeded' } })
    expect(await membership(member)).toMatchObject({ membershipStatus: 'active' })

    expect(await repairFailedMembershipCheckouts(payload)).toEqual({ invoices: 1, members: 0 })

    expect(await invoiceStatus(declined)).toBe('void')
    expect(await invoiceStatus(paid)).toBe('paid')
    expect(await membership(member)).toMatchObject({ membershipStatus: 'active' })
  })
})

describe('the "order shipped" email template of a database kept from before the tracking link', () => {
  const shippedTemplate = async () =>
    (
      await payload.find({
        collection: 'email-templates',
        where: { slug: { equals: 'order-shipped' } },
        limit: 1,
        depth: 0,
      })
    ).docs[0]

  type Node = { type?: string; text?: string; children?: Node[] }
  /** Swaps the children of the template's tracking line (its third list item). */
  const withTrackingLine = (content: unknown, children: Node[]) => {
    const copy = structuredClone(content) as { root: Node }
    const list = copy.root.children!.find((node) => node.type === 'list')!
    list.children![2].children = children
    return copy
  }
  const textNode = (text: string): Node =>
    ({ type: 'text', text, format: 0, style: '', mode: 'normal', detail: 0, version: 1 }) as Node

  it('gets the link where the template still has the seeded line', async () => {
    const seeded = await shippedTemplate()
    expect(JSON.stringify(seeded.content)).toContain('{{trackingUrl}}')

    // As the earlier seed wrote it: the number as text, and no sample address.
    const { trackingUrl: _dropped, ...formerSample } = seeded.sampleVariables as Record<
      string,
      unknown
    >
    await payload.update({
      collection: 'email-templates',
      id: seeded.id,
      data: {
        content: withTrackingLine(seeded.content, [
          textNode(FORMER_TRACKING_LINE),
        ]) as typeof seeded.content,
        sampleVariables: formerSample,
      },
    })
    expect(JSON.stringify((await shippedTemplate()).content)).not.toContain('trackingUrl')

    expect(await upgradeKeptData(payload)).toMatchObject({ templates: 1 })

    const upgraded = await shippedTemplate()
    expect(upgraded.content).toEqual(seeded.content)
    expect(upgraded.sampleVariables).toMatchObject({
      trackingUrl: expect.stringMatching(/^https:/),
    })
    expect(await upgradeKeptData(payload)).toMatchObject({ templates: 0 })
  })

  it('leaves a tracking line that an editor rewrote', async () => {
    const seeded = await shippedTemplate()
    const edited = withTrackingLine(seeded.content, [
      textNode('Track it with {{ trackingNumber }} at the post office.'),
    ])
    await payload.update({
      collection: 'email-templates',
      id: seeded.id,
      data: { content: edited as typeof seeded.content },
    })

    expect(await upgradeKeptData(payload)).toMatchObject({ templates: 0 })
    expect((await shippedTemplate()).content).toEqual(edited)
  })
})

describe('a database kept from before the "order refunded" email template', () => {
  const refundedTemplates = async () =>
    (
      await payload.find({
        collection: 'email-templates',
        where: { slug: { equals: 'order-refunded' } },
        depth: 0,
      })
    ).docs

  it('gets the template once, and keeps one an editor changed', async () => {
    const [seeded] = await refundedTemplates()
    await payload.delete({ collection: 'email-templates', id: seeded.id })

    expect(await upgradeKeptData(payload)).toMatchObject({ templates: 1 })
    const [added, ...more] = await refundedTemplates()
    expect(more).toHaveLength(0)
    expect(added).toMatchObject({ subject: seeded.subject, content: seeded.content })

    await payload.update({
      collection: 'email-templates',
      id: added.id,
      data: { subject: 'About your order {{ orderNumber }}' },
    })
    expect(await upgradeKeptData(payload)).toMatchObject({ templates: 0 })
    expect((await refundedTemplates())[0].subject).toBe('About your order {{ orderNumber }}')
  })
})

describe('permission grants stored before permissions 0.2', () => {
  it('get the title the plugin writes, and a second start changes nothing', async () => {
    const { docs: seeded } = await payload.find({
      collection: 'permission-grants',
      depth: 0,
      pagination: false,
      sort: 'id',
    })
    expect(seeded.length).toBeGreaterThan(0)
    expect(seeded.every((grant) => grant.title?.includes(' in '))).toBe(true)

    // Permissions 0.1 had no `title`; the Docker image adds the column, empty.
    await sql('UPDATE permission_grants SET title = NULL')

    expect(await upgradeKeptData(payload)).toMatchObject({ grants: seeded.length })
    const { docs: upgraded } = await payload.find({
      collection: 'permission-grants',
      depth: 0,
      pagination: false,
      sort: 'id',
    })
    expect(upgraded.map((grant) => grant.title)).toEqual(seeded.map((grant) => grant.title))
    expect(await upgradeKeptData(payload)).toMatchObject({ grants: 0 })
  })

  it('name their holder, also when stored while users were titled by email', async () => {
    const noor = (
      await payload.find({ collection: 'users', where: { email: { equals: 'noor@kiln.test' } } })
    ).docs[0]!
    const { docs: hers } = await payload.find({
      collection: 'permission-grants',
      depth: 0,
      pagination: false,
      where: { 'holder.value': { equals: noor.id } },
    })
    expect(hers.length).toBeGreaterThan(0)
    expect(hers.every((grant) => grant.title?.startsWith(`${noor.name} in `))).toBe(true)

    // Titles as they were stored while the users collection had `useAsTitle: 'email'`.
    for (const grant of hers) {
      const old = grant.title!.replace(noor.name, noor.email)
      await sql('UPDATE permission_grants SET title = ? WHERE id = ?', [old, grant.id])
    }

    expect(await upgradeKeptData(payload)).toMatchObject({ grants: hers.length })
    const { docs: renamed } = await payload.find({
      collection: 'permission-grants',
      depth: 0,
      pagination: false,
      where: { 'holder.value': { equals: noor.id } },
    })
    expect(renamed.map((grant) => grant.title).sort()).toEqual(
      hers.map((grant) => grant.title).sort(),
    )
    expect(renamed[0]!.title).toMatch(/^Noor Hendriks in /)
    expect(await upgradeKeptData(payload)).toMatchObject({ grants: 0 })
  })
})
