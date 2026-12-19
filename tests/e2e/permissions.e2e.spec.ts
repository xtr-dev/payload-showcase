import { expect, type Page, test } from '@playwright/test'

import { signIn, signInToAdmin, USERS } from '../helpers/e2e'

/**
 * The permissions plugin in the browser: what the seeded instructor finds in the admin panel,
 * and that the admin, the viewer and a member find what they did before. The rules themselves
 * are covered in tests/int/staff.int.spec.ts.
 *
 * The instructor saves nothing here: her account is shared by tests that run at the same time,
 * and a draft she saved would show in every other test that opens the same workshop.
 */

/** The titles in the first column of the list that is open. */
const listed = async (page: Page): Promise<string[]> => {
  await expect(page.locator('table tbody tr').first()).toBeVisible()
  return page
    .locator('table tbody tr td.cell-title, table tbody tr td.cell-reference')
    .allInnerTexts()
}

const workshopId = async (page: Page, title: string): Promise<number> => {
  const res = await page.request.get(
    `/api/workshops?where[title][equals]=${encodeURIComponent(title)}&depth=0&limit=1`,
  )
  const { docs } = (await res.json()) as { docs: Array<{ id: number }> }
  expect(docs, title).toHaveLength(1)
  return docs[0].id
}

test.describe('the instructor in the admin panel', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, USERS.noor, '/admin')
  })

  test('finds her own part of the studio in the navigation, and a note that says why', async ({
    page,
  }) => {
    await expect(page.getByTestId('staff-notice')).toContainText('Instructor demo account')
    const dashboard = page.locator('.dashboard')
    for (const name of ['Workshops', 'Sessions', 'Bookings', 'Permission Grants']) {
      await expect(dashboard.getByRole('heading', { name, exact: true })).toBeVisible()
    }
    for (const name of [
      'Orders',
      'Products',
      'Payments',
      'Users',
      'Roles',
      'Workflows',
      'Emails',
    ]) {
      await expect(dashboard.getByRole('heading', { name, exact: true })).toHaveCount(0)
    }
  })

  test('sees the bookings of the two workshops she teaches, with who booked', async ({ page }) => {
    await page.goto('/admin/collections/bookings?limit=100')
    const rows = page.locator('table tbody tr')
    // The seed makes three bookings. One is for a workshop she does not teach.
    await expect(rows).toHaveCount(2)
    const table = page.locator('table')
    await expect(table).toContainText('Hand-Building: Pinch, Coil & Slab')
    await expect(table).toContainText('Glaze Lab')
    await expect(table).not.toContainText('Wheel Throwing for Beginners')
    // The people who booked her workshops, by the title of their account, which is their name.
    await expect(table).toContainText('Jonas de Wit')
    await expect(table).toContainText('Mara Visser')
  })

  test('can save a draft of her own workshop and not publish it', async ({ page }) => {
    const id = await workshopId(page, 'Glaze Lab')
    await page.goto(`/admin/collections/workshops/${id}`)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Glaze Lab')
    await expect(page.locator('#field-title')).toBeEditable()
    await expect(page.locator('#action-save-draft')).toBeVisible()
    await expect(page.locator('#action-save')).toHaveCount(0)
  })

  test('reads another workshop and cannot change it', async ({ page }) => {
    const id = await workshopId(page, 'Mugs & Handles')
    await page.goto(`/admin/collections/workshops/${id}`)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Mugs & Handles')
    await expect(page.locator('#field-title')).not.toBeEditable()
    await expect(page.locator('#action-save, #action-save-draft')).toHaveCount(0)
    // The list has every published workshop, as the public site does, and nothing to create.
    await page.goto('/admin/collections/workshops?limit=100')
    expect(await listed(page)).toHaveLength(6)
    await expect(page.locator('a[href$="/workshops/create"]')).toHaveCount(0)
  })

  test('sees her own two grants, and is refused what the panel does not offer her', async ({
    page,
  }) => {
    await page.goto('/admin/collections/permission-grants')
    const rows = page.locator('table tbody tr')
    await expect(rows).toHaveCount(2)
    await expect(page.locator('table')).toContainText('Instructor')
    await expect(page.locator('table')).toContainText('Glaze Lab')

    const other = await workshopId(page, 'Mugs & Handles')
    const own = await workshopId(page, 'Glaze Lab')
    const refused: Array<[string, Promise<{ status: () => number }>]> = [
      [
        'publish her own',
        page.request.patch(`/api/workshops/${own}`, { data: { _status: 'published' } }),
      ],
      [
        'change another',
        page.request.patch(`/api/workshops/${other}?draft=true`, { data: { title: 'x' } }),
      ],
      ['read the orders of others', page.request.get('/api/orders/1')],
      ['edit a role', page.request.patch('/api/roles/1', { data: { capabilities: ['*'] } })],
    ]
    for (const [name, request] of refused) {
      expect([403, 404], name).toContain((await request).status())
    }
    expect((await page.request.get(`/api/workshops/${own}`).then((r) => r.json())).title).toBe(
      'Glaze Lab',
    )
  })
})

test.describe('the showcase section', () => {
  test('shows the roles and the instructor’s grants, and leads to her login', async ({ page }) => {
    await page.goto('/showcase#permissions')
    const section = page.locator('section#permissions')
    await expect(section.getByTestId('showcase-roles')).toContainText('Instructor')
    await expect(section.getByTestId('showcase-roles')).toContainText('bookings:read')
    await expect(section.getByTestId('showcase-roles')).toContainText('shop:manage')
    const grants = section.getByTestId('showcase-grants').getByRole('listitem')
    await expect(grants).toHaveCount(2)
    await expect(grants.first()).toContainText('Noor Hendriks: Instructor in')
    await section.getByRole('link', { name: 'Sign in as Noor Hendriks' }).click()
    await expect(page.getByLabel('Demo account')).toHaveValue(USERS.noor.email)
  })
})

test.describe('everybody else in the admin panel', () => {
  test('the admin has the roles, the grants and every booking, and may publish', async ({
    page,
  }) => {
    await signInToAdmin(page)
    await page.goto('/admin/collections/roles')
    await expect(page.locator('table')).toContainText('Instructor')
    await expect(page.locator('table')).toContainText('Shop')
    await page.goto('/admin/collections/permission-grants')
    await expect(page.locator('table tbody tr')).toHaveCount(2)
    await page.goto('/admin/collections/bookings?limit=100')
    expect(await page.locator('table tbody tr').count()).toBeGreaterThanOrEqual(3)
    const id = await workshopId(page, 'Mugs & Handles')
    await page.goto(`/admin/collections/workshops/${id}`)
    await expect(page.locator('#field-title')).toBeEditable()
    await expect(page.locator('#action-save')).toBeVisible()
    // The capability picker of the plugin, on a role.
    await page.goto('/admin/collections/roles/1')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Instructor|Shop/)
    await expect(
      page.getByText('workshops:read').or(page.getByText('shop:manage')).first(),
    ).toBeVisible()
  })

  test('the viewer reads the roles and the seeded grants and changes neither', async ({ page }) => {
    await signIn(page, USERS.viewer, '/admin')
    await page.goto('/admin/collections/roles')
    await expect(page.locator('table tbody tr')).toHaveCount(2)
    await page.goto('/admin/collections/permission-grants')
    await expect(page.locator('table tbody tr')).toHaveCount(2)
    await expect(page.locator('a[href$="/create"]')).toHaveCount(0)
    const res = await page.request.patch('/api/roles/1', { data: { label: 'x' } })
    expect(res.status()).toBe(403)
  })

  test('a member is kept out of the admin panel and holds nothing', async ({ page }) => {
    await signIn(page, USERS.jonas)
    const me = await (await page.request.get('/api/permissions/me')).json()
    expect(me).toMatchObject({ global: [], scopes: {}, superUser: false })
    await page.goto('/admin')
    await expect(page.getByText(/Unauthorized|not allowed/i).first()).toBeVisible()
  })
})
