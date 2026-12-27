import { expect, test } from '@playwright/test'

import { plainURL, registerMember, signInWithForm, signInWithPicker, USERS } from '../helpers/e2e'

/**
 * The login page of the demo: the account picker, the email and password form behind it, and the
 * switch that turns the picker off. Signing in as Mara through the picker is covered by the
 * accounts test in site.e2e.spec.ts.
 */
test.describe('demo account picker', () => {
  test('lists the seeded accounts with what each has in the demo', async ({ page }) => {
    await page.goto('/login')
    const picker = page.getByLabel('Demo account')
    await expect(picker.getByRole('option')).toHaveText([
      'Mara Visser, member',
      'Jonas de Wit, member',
      'Lotte Smit, member',
      'Noor Hendriks, instructor, admin panel',
      'Pim Jansen, admin panel, read-only',
      'Ilse Bakker, admin',
    ])
    await expect(picker).toHaveAccessibleDescription(/active Studio Member membership/)
    await expect(page.getByLabel('Email')).toHaveCount(0)

    await picker.selectOption({ label: 'Jonas de Wit, member' })
    await expect(picker).toHaveAccessibleDescription(/Open Studio membership was declined/)
    await expect(page.getByRole('button', { name: 'Sign in as Jonas' })).toBeVisible()

    await picker.selectOption({ label: 'Lotte Smit, member' })
    await expect(picker).toHaveAccessibleDescription(/membership, which has ended/)

    await picker.selectOption({ label: 'Noor Hendriks, instructor, admin panel' })
    await expect(picker).toHaveAccessibleDescription(/Teaches two workshops/)

    await picker.selectOption({ label: 'Pim Jansen, admin panel, read-only' })
    await expect(picker).toHaveAccessibleDescription(/cannot change anything/)

    await picker.selectOption({ label: 'Ilse Bakker, admin' })
    await expect(picker).toHaveAccessibleDescription(/Payload admin panel/)
  })

  test('keeps the registration page one link away', async ({ page }) => {
    await page.goto('/login?next=%2Fmailbox')
    await page.getByRole('link', { name: 'create your own' }).click()
    await expect(page).toHaveURL(/\/register\?next=%2Fmailbox/)
    await expect(page.getByLabel('Your name')).toBeVisible()
  })

  test.describe('as Jonas', () => {
    // Both tests log in as Jonas. One after the other, because Payload counts failed logins on
    // the account and logins of one account that overlap undo each other's changes.
    test.describe.configure({ mode: 'serial' })

    test('says so when the seeded password no longer works and offers the form', async ({
      page,
    }) => {
      // The request goes to the real login endpoint with another password than the seeded one,
      // which is what the picker sends on a site where the account's password was changed.
      await page.route('**/api/users/login', (route) =>
        route.continue({
          postData: JSON.stringify({ ...route.request().postDataJSON(), password: 'changed-here' }),
        }),
      )
      await signInWithPicker(page, USERS.jonas, '/account')
      const alert = page.getByRole('alert').filter({ hasText: 'Jonas de Wit' })
      await expect(alert).toContainText('the password of this demo account has been changed')
      await expect(page).toHaveURL(/\/login/)

      await alert.getByRole('link', { name: 'Sign in with an email and password' }).click()
      await expect(page).toHaveURL(/\/login\?form=manual&next=%2Faccount/)
      await expect(page.getByLabel('Email')).toBeVisible()
      await expect(page.getByLabel('Password')).toBeVisible()
    })

    test('signs a member in and returns to the page that asked for it', async ({ page }) => {
      await page.goto('/membership/join/open-studio')
      await expect(page).toHaveURL(/\/login\?next=%2Fmembership%2Fjoin%2Fopen-studio/)
      await page.getByLabel('Demo account').selectOption(USERS.jonas.email)
      await page.getByRole('button', { name: 'Sign in as Jonas' }).click()
      await page.waitForURL('/membership/join/open-studio')

      await page.goto('/account')
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome back, Jonas')
      await expect(page.getByTestId('bookings').getByRole('listitem')).toHaveCount(1)
      await expect(page.getByRole('link', { name: 'Admin panel' })).toHaveCount(0)
    })
  })

  test('takes the admin to the admin panel, with a link to it in the account area', async ({
    page,
  }) => {
    // The only test that logs the admin in on the login page (see createSeededSessions).
    await signInWithPicker(page, USERS.admin)
    await page.waitForURL(/\/admin$/)
    await expect(page.getByRole('link', { name: 'Workshops' }).first()).toBeVisible()

    await page.goto('/account')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome back, Ilse')
    await page.getByRole('link', { name: 'Admin panel' }).click()
    await page.waitForURL(/\/admin$/)
  })

  test('takes the viewer to the admin panel, which says that it is read-only', async ({ page }) => {
    // The only test that logs the viewer in on the login page (see createSeededSessions).
    await signInWithPicker(page, USERS.viewer)
    await page.waitForURL(/\/admin$/)
    await expect(page.getByTestId('read-only-notice')).toContainText('Read-only demo account')
    await expect(page.getByRole('link', { name: 'Workflows' }).first()).toBeVisible()
  })

  test('takes the instructor to the admin panel from a link that names her account', async ({
    page,
  }) => {
    // The only test that logs the instructor in on the login page (see createSeededSessions).
    await page.goto(`/login?account=${encodeURIComponent(USERS.noor.email)}`)
    await expect(page.getByLabel('Demo account')).toHaveValue(USERS.noor.email)
    await page.getByRole('button', { name: 'Sign in as Noor' }).click()
    await page.waitForURL(/\/admin$/)
    await expect(page.getByTestId('staff-notice')).toContainText('Instructor demo account')

    await page.goto('/account')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome back, Noor')
    await expect(page.getByRole('link', { name: 'Admin panel' })).toBeVisible()
  })

  test('shows the viewer’s login on the admin panel’s own login screen, and the admin’s while it is public', async ({
    page,
  }) => {
    await page.goto('/admin/login')
    const hint = page.getByTestId('demo-login-hint')
    await expect(hint).toContainText('viewer@kiln.test and password kiln-viewer')
    await expect(hint).toContainText('noor@kiln.test and password kiln-instructor')
    await expect(hint).toContainText('admin@kiln.test and password kiln-admin')
  })
})

test.describe('email and password form', () => {
  test('signs in an account that a visitor registered', async ({ page }) => {
    const email = await registerMember(page, 'Roos Formulier')
    await page.getByRole('button', { name: 'Sign out' }).click()
    await page.waitForURL('/')

    await page.goto('/login')
    await page.getByRole('link', { name: 'Sign in with another account' }).click()
    await expect(page).toHaveURL(/\/login\?form=manual/)
    await expect(page.getByRole('link', { name: 'Back to the demo accounts' })).toBeVisible()

    await signInWithForm(page, { email, password: 'e2e-password' })
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome back, Roos')
  })
})

test.describe('with the picker switched off', () => {
  test('the login page is the email and password form', async ({ page }) => {
    await page.goto(plainURL('/login'))
    await expect(page.getByLabel('Email')).toBeVisible()
    await expect(page.getByLabel('Password')).toBeVisible()
    await expect(page.getByLabel('Demo account')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Back to the demo accounts' })).toHaveCount(0)
    await expect(page.getByText(USERS.mara.password)).toHaveCount(0)
    expect(await page.content()).not.toContain(USERS.mara.password)

    // The seeded accounts still exist there, and the form signs them in.
    await page.getByLabel('Email').fill(USERS.mara.email)
    await page.getByLabel('Password').fill(USERS.mara.password)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await page.waitForURL(plainURL('/account'))
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome back, Mara')
  })

  test('the admin panel’s login screen shows no demo login', async ({ page }) => {
    await page.goto(plainURL('/admin/login'))
    await expect(page.getByLabel('Email')).toBeVisible()
    await expect(page.getByTestId('demo-login-hint')).toHaveCount(0)
    expect(await page.content()).not.toContain(USERS.admin.password)
    expect(await page.content()).not.toContain(USERS.viewer.password)
  })
})
