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
import {
  FORMER_STUDIO_CONTACT,
  STUDIO_ADDRESS,
  STUDIO_ADDRESS_LINES,
  STUDIO_ADDRESS_SHORT,
} from '@/lib/studioAddress'
import { seed } from '@/seed'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * Kiln & Co. is fictional, so the address it gives must not be one that exists. The site once
 * said Strandweg 12, 2042 AA Zandvoort: Strandweg is a street in Zandvoort and 2042 AA is the
 * postcode of the beach pavilions there. These tests fail when that street, that postcode or the
 * phone number that went with them is back in the seeded database, the footer or an email.
 */

/** The former street in any casing, and the former postcode with or without its space. */
const FORMER = [/strandweg/i, /2042\s?AA/i, /\+31\s?23\s?000\s?0000/] as const

const expectNoFormerContact = (text: string, where: string): void => {
  for (const pattern of FORMER) {
    expect(pattern.test(text), `${where} contains ${pattern}`).toBe(false)
  }
}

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

describe('the studio address', () => {
  it('is not in any row of the seeded database in its former form', async () => {
    const tables = await sql("SELECT name FROM sqlite_master WHERE type = 'table'")
    // The seed fills well over thirty tables; fewer would mean this looked at the wrong database.
    expect(tables.length).toBeGreaterThan(30)

    let rows = 0
    for (const { name } of tables) {
      for (const row of await sql(`SELECT * FROM "${String(name)}"`)) {
        rows += 1
        expectNoFormerContact(JSON.stringify(Object.values(row).map(String)), `table ${name}`)
      }
    }
    expect(rows).toBeGreaterThan(200)
  })

  it('is the fictional one in the site settings, without a phone number', async () => {
    const { contact } = await payload.findGlobal({ slug: 'site-settings' })
    expect(contact?.address).toBe('Botenloodsweg 12\n2042 SD Zandvoort aan Zee')
    expect(contact?.address).toBe(STUDIO_ADDRESS_LINES)
    expect(contact?.phone ?? null).toBeNull()
    expect(contact?.email).toBe('hello@kiln.test')
  })

  it('is the same in the footer, which says that it does not exist', async () => {
    const html = await footerHtml()
    expect(html).toContain(STUDIO_ADDRESS.street)
    expect(html).toContain(`${STUDIO_ADDRESS.postcode} ${STUDIO_ADDRESS.town}`)
    expect(html).toContain('is a fictional studio and its address does not exist')
    expectNoFormerContact(html, 'the footer')
  })

  it('is the same in the footer of every email', () => {
    expect(STUDIO_ADDRESS_SHORT).toBe('Botenloodsweg 12, Zandvoort aan Zee')
    expect(kilnEmailLayout.html).toContain(`Kiln &amp; Co. · ${STUDIO_ADDRESS_SHORT} ·`)
    expect(kilnEmailLayout.text).toContain(`Kiln & Co. · ${STUDIO_ADDRESS_SHORT} ·`)
    expectNoFormerContact(kilnEmailLayout.html, 'the HTML email layout')
    expectNoFormerContact(kilnEmailLayout.text ?? '', 'the plain text email layout')
  })
})

describe('a database kept from when the studio had a real street', () => {
  it('gets the fictional address and loses the phone number at the next start', async () => {
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { contact: { email: 'hello@kiln.test', ...FORMER_STUDIO_CONTACT } },
    })
    expect(await footerHtml()).toContain('Strandweg 12')

    expect(await upgradeKeptData(payload)).toMatchObject({ settings: 1 })

    const { contact, openingHours } = await payload.findGlobal({ slug: 'site-settings' })
    expect(contact).toMatchObject({ email: 'hello@kiln.test', address: STUDIO_ADDRESS_LINES })
    expect(contact?.phone ?? null).toBeNull()
    expect(openingHours).toHaveLength(3)
    expectNoFormerContact(await footerHtml(), 'the footer')

    // Nothing is left for a second start.
    expect(await upgradeKeptData(payload)).toMatchObject({ settings: 0 })
  })

  it('keeps an address and a phone number that an admin entered', async () => {
    const entered = { email: 'hello@kiln.test', address: 'Vloedlijnpad 7', phone: '555 0100' }
    await payload.updateGlobal({ slug: 'site-settings', data: { contact: entered } })

    expect(await upgradeKeptData(payload)).toMatchObject({ settings: 0 })
    expect((await payload.findGlobal({ slug: 'site-settings' })).contact).toMatchObject(entered)
  })
})
