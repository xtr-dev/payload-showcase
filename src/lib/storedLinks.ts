import type { Payload } from 'payload'

import { DEFAULT_SITE_URL, siteUrl } from './mailing'

/** The collections that store text with the site's address in it, and the fields that hold it. */
const STORED_LINKS = [
  // Queued and sent mail. A pending row is what the job queue delivers later, as stored.
  { collection: 'emails', fields: ['html', 'text', 'variables'] },
  // Captured mail, which the demo mailbox shows.
  { collection: 'mail-outbox', fields: ['html', 'text', 'headers'] },
  // `sampleVariables.siteUrl` fills the links of a template's preview.
  { collection: 'email-templates', fields: ['sampleVariables'] },
] as const

/**
 * The default address as it appears in stored text. The lookahead keeps another port that starts
 * with the same digits (`http://localhost:30001`) from matching.
 */
const DEFAULT_ADDRESS = new RegExp(`${DEFAULT_SITE_URL.replace(/[.]/g, '\\.')}(?![0-9])`, 'g')

/**
 * Makes the links in stored mail point at this site.
 *
 * Mail is rendered when it is created, and the rendered text holds the site's address
 * (`siteUrl()`), which comes from NEXT_PUBLIC_SERVER_URL. The demo data is created before that
 * variable has its final value: the Docker image seeds while it is built, for any host, so its
 * seeded mail and the sample variables of its templates link to the default,
 * `http://localhost:3000`. The same goes for mail a server created before the variable was set.
 *
 * This runs at every start (src/seed/onInit.ts). When the variable names another address than
 * the default, it replaces the default address in the stored mail, in the captured copies and in
 * the templates' sample variables. That covers mail that is still waiting for its send time, so
 * a seeded reminder is delivered with links that work. It writes straight to the database: the
 * mailing plugin's hooks, which would render or queue a mail again, do not run.
 *
 * Without the variable, or with the default as its value, nothing is read or written. Rows that
 * do not contain the default address are left alone, so a second start changes nothing.
 *
 * Returns how many documents were changed. A failure is logged and does not stop the server.
 */
export const pointStoredLinksAtSite = async (payload: Payload): Promise<number> => {
  const address = siteUrl()
  if (address === DEFAULT_SITE_URL) return 0
  const rewrite = (value: string): string => value.replace(DEFAULT_ADDRESS, address)
  let changed = 0
  try {
    for (const { collection, fields } of STORED_LINKS) {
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
          for (const field of fields) {
            const value = (doc as unknown as Record<string, unknown>)[field]
            if (typeof value === 'string') {
              if (rewrite(value) !== value) data[field] = rewrite(value)
            } else if (value && typeof value === 'object') {
              // A JSON field: the address is inside one of its string values.
              const json = JSON.stringify(value)
              if (rewrite(json) !== json) data[field] = JSON.parse(rewrite(json))
            }
          }
          if (Object.keys(data).length === 0) continue
          // The database adapter stamps a row it updates. The mail did not change for its
          // reader, so it keeps its date: the admin panel sorts and filters on it.
          data.updatedAt = doc.updatedAt
          await payload.db.updateOne({ collection, id: doc.id, data })
          changed += 1
        }
        if (!hasNextPage) break
      }
    }
  } catch (error) {
    payload.logger.error({
      err: error,
      msg: 'Could not point the links in stored mail at the site',
    })
  }
  if (changed > 0) {
    payload.logger.info(
      `Links in ${changed} stored email(s) and template(s) pointed at ${DEFAULT_SITE_URL}: they now point at ${address}.`,
    )
  }
  return changed
}
