import fs from 'fs'
import os from 'os'
import path from 'path'
import type { Payload } from 'payload'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { SiteFooter } from '@/components/layout/SiteFooter'
import { kilnEmailLayout } from '@/lib/emailLayout'
import { upgradeKeptData } from '@/lib/keptData'
import { seed } from '@/seed'
import { FORMER_TOWN_TEXTS, HERO_EYEBROW } from '@/seed/core'
import { PHOTOS } from '@/seed/photos'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * Kiln & Co. is fictional, and the site gives it no postal address, phone number or contact
 * email address: a visitor could take them for real and write or travel to them. The site once
 * printed a street in its footer and in the footer of every email, first a real one (Strandweg
 * 12, postcode 2042 AA) and then an invented one (Botenloodsweg 12). These tests fail when a
 * street, the phone number or the contact address is back in the seeded database, the footer or
 * an email, and they check that mail stored by those versions loses the line.
 *
 * `hello@kiln.test` is still the default sender of the site's mail (MAIL_FROM in
 * src/plugins/mailing.ts), so it is expected in the sender of a stored email and nowhere else.
 * The studio is in no real town either. The homepage's hero line and the alt text of its dune
 * photo once said Zandvoort; the last tests here fail when a town is back in them, and check
 * that a kept database loses it. The delivery addresses of the demo orders, which do name a
 * town, are a customer's and are demo data of their own.
 */

/** Both former streets in any casing, the first one's postcode, and the former phone number. */
const FORMER = [/strandweg/i, /botenloodsweg/i, /2042\s?AA/i, /\+31\s?23\s?000\s?0000/] as const

const CONTACT_EMAIL = 'hello@kiln.test'

/** The columns that hold the sender of a stored email, where the address above belongs. */
const SENDER_COLUMNS = ['from', 'from_name', 'headers']

const expectNoFormerContact = (text: string, where: string): void => {
  for (const pattern of FORMER) {
    expect(pattern.test(text), `${where} contains ${pattern}`).toBe(false)
  }
}

/** The footer lines that src/lib/emailLayout.ts wrote into an email before the address went. */
const formerFooter = (address: string) => ({
  html: `        Kiln &amp; Co. · ${address} · <a href="mailto:hello@kiln.test" style="color:#5b4637;">hello@kiln.test</a><br>\n`,
  text: `Kiln & Co. · ${address} · hello@kiln.test\n`,
})

let t: TestPayload
let payload: Payload

type Row = Record<string, unknown>

/** Runs SQL on the test database, past Payload, so no access rule or field hook hides a value. */
const sql = async (statement: string): Promise<Row[]> => {
  const { client } = payload.db as unknown as {
    client: { execute: (query: string) => Promise<{ rows: Row[] }> }
  }
  return (await client.execute(statement)).rows
}

/** The site footer as HTML. It is a server component that reads the site settings itself. */
const footerHtml = async (): Promise<string> =>
  renderToStaticMarkup((await SiteFooter()) as ReactNode)

beforeAll(async () => {
  t = await getTestPayload()
  payload = t.payload
  await seed(payload)
})

afterAll(async () => {
  await t?.cleanup()
})

describe('this test file', () => {
  it('runs on a temporary database, although it imports a component that loads the config', async () => {
    // `SiteFooter` is imported at the top of this file, and with it the Payload config, before
    // any line of the file runs. A config that had fallen back to its defaults would connect
    // to ./kiln.db in the checkout, and the seed above would have emptied a developer's data.
    const [{ file }] = (await sql('PRAGMA database_list')) as Array<{ file: string }>
    expect(file).toBe(path.join(fs.realpathSync(process.env.KILN_TEST_DIR!), 'test.db'))
    expect(fs.realpathSync(file).startsWith(fs.realpathSync(os.tmpdir()))).toBe(true)
    expect(path.resolve(process.env.MEDIA_DIR!).startsWith(process.env.KILN_TEST_DIR!)).toBe(true)
    expect(path.resolve(file)).not.toBe(path.resolve('kiln.db'))
  })
})

describe('the studio', () => {
  it('has no street, phone number or contact email in any row of the seeded database', async () => {
    const tables = await sql("SELECT name FROM sqlite_master WHERE type = 'table'")
    // The seed fills well over thirty tables; fewer would mean this looked at the wrong database.
    expect(tables.length).toBeGreaterThan(30)

    let rows = 0
    for (const { name } of tables) {
      for (const row of await sql(`SELECT * FROM "${String(name)}"`)) {
        rows += 1
        expectNoFormerContact(JSON.stringify(Object.values(row).map(String)), `table ${name}`)
        for (const [column, value] of Object.entries(row)) {
          if (SENDER_COLUMNS.includes(column)) continue
          expect(String(value), `${name}.${column}`).not.toContain(CONTACT_EMAIL)
        }
      }
    }
    expect(rows).toBeGreaterThan(200)
  })

  it('has no contact details in the site settings, which have no field for them', async () => {
    const settings = await payload.findGlobal({ slug: 'site-settings' })
    expect(settings).not.toHaveProperty('contact')
    const columns = await sql("SELECT name FROM pragma_table_info('site_settings')")
    expect(columns.map(({ name }) => String(name)).filter((name) => /contact/.test(name))).toEqual(
      [],
    )
  })

  it('has a footer with the opening hours and no address or email link', async () => {
    const html = await footerHtml()
    expect(html).toContain('Opening hours')
    expect(html).toContain('Closed (kiln day)')
    expect(html).not.toContain('<address')
    expect(html).not.toContain('mailto:')
    expect(html).not.toContain(CONTACT_EMAIL)
    expect(html).not.toMatch(/>\s*Visit\s*</)
    expect(html).toContain('Kiln &amp; Co. is a fictional studio. This site is a demo')
    expect(html).not.toMatch(/\baddress\b/i)
    expectNoFormerContact(html, 'the footer')
  })

  it('has no address or contact email in the footer of an email', () => {
    for (const [name, layout] of [
      ['the HTML email layout', kilnEmailLayout.html],
      ['the plain text email layout', kilnEmailLayout.text ?? ''],
    ] as const) {
      expectNoFormerContact(layout, name)
      expect(layout, name).not.toContain(CONTACT_EMAIL)
      expect(layout, name).not.toContain('mailto:')
      // The line that says how to change the email settings is still the footer.
      expect(layout, name).toContain('/account#settings')
    }
  })
})

describe('mail stored while the footer of an email gave an address', () => {
  it('loses that line at the next start, and nothing else', async () => {
    const [captured, second] = (
      await payload.find({ collection: 'mail-outbox', limit: 2, sort: 'id', depth: 0 })
    ).docs
    const [queued] = (await payload.find({ collection: 'emails', limit: 1, sort: 'id', depth: 0 }))
      .docs
    const htmlAnchor = '        You get this email because'
    const textAnchor = 'Manage your email settings:'
    for (const doc of [captured, second, queued]) {
      expect(doc.html).toContain(htmlAnchor)
      expect(doc.text).toContain(textAnchor)
    }

    // The same messages as each of the two earlier versions stored them.
    const invented = formerFooter('Botenloodsweg 12, Zandvoort aan Zee')
    const real = formerFooter('Strandweg 12, Zandvoort aan Zee')
    const withLine = (
      doc: { html?: string | null; text?: string | null },
      line: { html: string; text: string },
    ) => ({
      html: doc.html!.replace(htmlAnchor, line.html + htmlAnchor),
      text: doc.text!.replace(textAnchor, line.text + textAnchor),
    })
    await payload.db.updateOne({
      collection: 'mail-outbox',
      id: captured.id,
      data: { ...withLine(captured, invented), updatedAt: captured.updatedAt },
    })
    await payload.db.updateOne({
      collection: 'emails',
      id: queued.id,
      data: { ...withLine(queued, real), updatedAt: queued.updatedAt },
    })
    const stored = await payload.findByID({ collection: 'mail-outbox', id: captured.id })
    expect(stored.html).toContain('Botenloodsweg 12')
    expect(stored.html).toContain('mailto:hello@kiln.test')

    expect(await upgradeKeptData(payload)).toMatchObject({ mail: 2 })

    const after = await payload.findByID({ collection: 'mail-outbox', id: captured.id })
    expect({ html: after.html, text: after.text }).toEqual({
      html: captured.html,
      text: captured.text,
    })
    expect(after.updatedAt).toBe(captured.updatedAt)
    const afterQueued = await payload.findByID({ collection: 'emails', id: queued.id })
    expect({ html: afterQueued.html, text: afterQueued.text }).toEqual({
      html: queued.html,
      text: queued.text,
    })
    // A message that never had the line is as it was.
    const untouched = await payload.findByID({ collection: 'mail-outbox', id: second.id })
    expect(untouched).toEqual(second)

    // Nothing is left for a second start.
    expect(await upgradeKeptData(payload)).toMatchObject({ mail: 0 })
  })
})

describe('the town the studio was once placed in', () => {
  const dunesPhoto = async () => {
    const { docs } = await payload.find({
      collection: 'media',
      where: { filename: { equals: PHOTOS.aboutDunes.file } },
      limit: 1,
    })
    return docs[0]
  }

  it('is not in the homepage texts, the photos or their file names of a seeded database', async () => {
    const home = await payload.findGlobal({ slug: 'home', depth: 0 })
    expect(home.hero?.eyebrow).toBe('Ceramics studio by the sea')
    expect(home.hero?.eyebrow).toBe(HERO_EYEBROW)
    expect(JSON.stringify(home)).not.toMatch(/zandvoort/i)

    const { docs } = await payload.find({ collection: 'media', limit: 100, depth: 0 })
    expect(docs.length).toBeGreaterThan(5)
    for (const photo of docs) {
      expect(`${photo.alt} ${photo.filename}`).not.toMatch(/zandvoort/i)
    }
    expect((await dunesPhoto()).alt).toBe(
      'A sandy path along a post fence and dune grass, leading down to the beach.',
    )
  })

  it('goes from the texts of a kept database that are still the seeded ones', async () => {
    const home = await payload.findGlobal({ slug: 'home', depth: 0 })
    const photo = await dunesPhoto()
    await payload.updateGlobal({
      slug: 'home',
      data: { hero: { ...home.hero, eyebrow: FORMER_TOWN_TEXTS.heroEyebrow } },
    })
    await payload.update({
      collection: 'media',
      id: photo.id,
      data: { alt: FORMER_TOWN_TEXTS.dunesAlt },
    })

    expect(await upgradeKeptData(payload)).toMatchObject({ texts: 2 })

    const after = await payload.findGlobal({ slug: 'home', depth: 0 })
    expect(after.hero).toEqual({ ...home.hero, eyebrow: HERO_EYEBROW })
    // The rest of the homepage is as it was.
    expect(after.about).toEqual(home.about)
    expect(after.heroVariantB).toEqual(home.heroVariantB)
    const photoAfter = await dunesPhoto()
    expect(photoAfter.alt).toBe(PHOTOS.aboutDunes.alt)
    expect(photoAfter.url).toBe(photo.url)

    // Nothing is left for a second start.
    expect(await upgradeKeptData(payload)).toMatchObject({ texts: 0 })
  })

  it('stays in a hero line and an alt text that an editor wrote', async () => {
    const home = await payload.findGlobal({ slug: 'home', depth: 0 })
    const photo = await dunesPhoto()
    const written = { eyebrow: 'Pottery in Zandvoort since 2019', alt: 'The dunes of Zandvoort.' }
    await payload.updateGlobal({
      slug: 'home',
      data: { hero: { ...home.hero, eyebrow: written.eyebrow } },
    })
    await payload.update({ collection: 'media', id: photo.id, data: { alt: written.alt } })

    expect(await upgradeKeptData(payload)).toMatchObject({ texts: 0 })

    expect((await payload.findGlobal({ slug: 'home', depth: 0 })).hero?.eyebrow).toBe(
      written.eyebrow,
    )
    expect((await dunesPhoto()).alt).toBe(written.alt)
  })
})
