import { redactProviderData } from '@xtr-dev/payload-billing'
import { backfillProductDescriptionText } from '@xtr-dev/payload-ecommerce'
import type { Payload } from 'payload'

import { FORMER_STUDIO_CONTACT, STUDIO_ADDRESS_LINES } from './studioAddress'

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
 *
 * Returns how many rows each step changed. A failure is logged and does not stop the server:
 * the site works without any of the steps, with a weaker search and the old payment rows and
 * settings as they were.
 */
export const upgradeKeptData = async (
  payload: Payload,
): Promise<{ products: number; payments: number; settings: number }> => {
  const changed = { products: 0, payments: 0, settings: 0 }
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
  if (changed.products > 0 || changed.payments > 0 || changed.settings > 0) {
    payload.logger.info(
      `Data from an earlier version: filled the search text of ${changed.products} product(s), ` +
        `removed the return token from the provider data of ${changed.payments} payment(s), ` +
        `replaced the former studio address in ${changed.settings} settings document(s).`,
    )
  }
  return changed
}
