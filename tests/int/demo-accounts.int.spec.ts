import { handleEndpoints, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { applyAdminPassword, privateAdminPassword } from '@/lib/adminPassword'
import { adminLoginIsPublic, configuredDemoAccounts, getDemoAccounts } from '@/lib/demoAccounts'
import { MAIL_OUTBOX_SLUG } from '@/lib/mailOutbox'
import { setNewsletterSubscription } from '@/lib/mailing'
import type { User } from '@/payload-types'
import { seed, type SeedContext } from '@/seed'
import { SEED_USERS } from '@/seed/data'

import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * The demo's shared accounts (the seeded members and the read-only viewer) stay usable whatever
 * a visitor does while signed in as one, and the admin's password comes from ADMIN_PASSWORD on a
 * public site.
 */

let t: TestPayload
let payload: Payload
let ctx: SeedContext
let mara: User

const [MARA, JONAS] = SEED_USERS.members
const SHARED = [MARA, JONAS, SEED_USERS.viewer]

/** Signs in through Payload's login operation; rejects when the login is refused. */
const login = async (account: { email: string; password: string }) => {
  const { token, user } = await payload.login({ collection: 'users', data: account })
  if (!token || !user) throw new Error(`No session for ${account.email}`)
  return { token, user }
}

const rest = async (
  requestPath: string,
  { jwt, method = 'GET', body }: { jwt?: string; method?: string; body?: unknown } = {},
): Promise<{ status: number; body: string }> => {
  const res = await handleEndpoints({
    config: payload.config,
    request: new Request(`http://localhost/api${requestPath}`, {
      method,
      headers: {
        ...(jwt ? { Authorization: `JWT ${jwt}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  })
  return { status: res.status, body: await res.text() }
}

beforeAll(async () => {
  t = await getTestPayload()
  payload = t.payload
  ctx = await seed(payload)
  ;[mara] = ctx.members
})

afterAll(async () => {
  await t?.cleanup()
})

describe('a shared demo account', () => {
  it('keeps its name, email and password when the visitor signed in as it changes them', async () => {
    for (const account of SHARED) {
      const { token, user } = await login(account)
      for (const data of [
        { password: 'mine-now-123' },
        { email: 'mine-now@example.org' },
        { name: 'Somebody Else' },
      ]) {
        const res = await rest(`/users/${user.id}`, { jwt: token, method: 'PATCH', body: data })
        expect([400, 403], `${account.email} ${Object.keys(data)[0]}`).toContain(res.status)
      }
      const after = await payload.findByID({ collection: 'users', id: user.id })
      expect(after.email).toBe(account.email)
      expect(after.name).toBe(account.name)
      // The next visitor signs in with the public password.
      expect((await login(account)).user.id).toBe(user.id)
      await expect(login({ email: account.email, password: 'mine-now-123' })).rejects.toThrow()
    }
  })

  it('cannot be deleted by the visitor signed in as it', async () => {
    for (const account of SHARED) {
      const { token, user } = await login(account)
      const res = await rest(`/users/${user.id}`, { jwt: token, method: 'DELETE' })
      expect(res.status, account.email).toBe(403)
      expect((await payload.findByID({ collection: 'users', id: user.id })).email).toBe(
        account.email,
      )
    }
  })

  it('still takes the changes the site makes for a member', async () => {
    // The newsletter setting on the account page, and a membership that billing activates.
    await setNewsletterSubscription(payload, mara, false)
    expect((await payload.findByID({ collection: 'users', id: mara.id })).newsletter).toBe(false)
    await setNewsletterSubscription(payload, mara, true)
    const jonas = await payload.update({
      collection: 'users',
      id: ctx.members[1].id,
      data: { membershipStatus: 'pending' },
    })
    expect(jonas.membershipStatus).toBe('pending')
    // Writing back the same name and email is not a change.
    await payload.update({
      collection: 'users',
      id: mara.id,
      data: { name: MARA.name, email: MARA.email },
      user: mara,
      overrideAccess: false,
    })
  })

  it('is not changed by server code that forgets who is asking', async () => {
    await expect(
      payload.update({ collection: 'users', id: mara.id, data: { password: 'server-side-1' } }),
    ).rejects.toThrow(/shared demo account|invalid/i)
    await expect(
      payload.update({ collection: 'users', id: mara.id, data: { email: 'moved@example.org' } }),
    ).rejects.toThrow()
    expect((await login(MARA)).user.id).toBe(mara.id)
  })

  it('can be changed by an admin', async () => {
    const renamed = await payload.update({
      collection: 'users',
      id: ctx.members[1].id,
      data: { name: 'Jonas de Witt' },
      user: ctx.admin,
      overrideAccess: false,
    })
    expect(renamed.name).toBe('Jonas de Witt')
    await payload.update({
      collection: 'users',
      id: ctx.members[1].id,
      data: { name: JONAS.name },
      user: ctx.admin,
      overrideAccess: false,
    })
  })

  it('cannot have its password reset through "forgot password"', async () => {
    const outbox = () => payload.count({ collection: MAIL_OUTBOX_SLUG })
    const before = (await outbox()).totalDocs
    for (const account of SHARED) {
      const res = await rest('/users/forgot-password', {
        method: 'POST',
        body: { email: account.email },
      })
      expect(res.status, account.email).toBe(403)
      await expect(
        payload.forgotPassword({ collection: 'users', data: { email: account.email } }),
      ).rejects.toThrow(/shared demo account/)
    }
    // No reset link was mailed, so none is in the demo mailbox.
    expect((await outbox()).totalDocs).toBe(before)

    // A token that got onto the account some other way does not work either.
    await payload.db.updateOne({
      collection: 'users',
      id: mara.id,
      data: {
        resetPasswordToken: 'planted-token',
        resetPasswordExpiration: new Date(Date.now() + 3_600_000).toISOString(),
      },
      returning: false,
    })
    const reset = await rest('/users/reset-password', {
      method: 'POST',
      body: { token: 'planted-token', password: 'reset-by-visitor-1' },
    })
    expect(reset.status).toBe(403)
    expect((await login(MARA)).user.id).toBe(mara.id)
  })

  it('is not locked for the next visitor by failed logins', async () => {
    for (const account of SHARED) {
      for (let attempt = 0; attempt < 7; attempt++) {
        await expect(login({ email: account.email, password: 'wrong-guess' })).rejects.toThrow()
      }
      expect((await login(account)).user.email, account.email).toBe(account.email)
    }
  })
})

describe('an account a visitor registered', () => {
  it('changes its own name and password, resets a forgotten password and is locked after five failed logins', async () => {
    const account = { email: 'roos@example.org', password: 'first-password' }
    const created = await rest('/users', {
      method: 'POST',
      body: { name: 'Roos', ...account },
    })
    expect(created.status).toBe(201)
    const { token, user } = await login(account)

    const changed = await rest(`/users/${user.id}`, {
      jwt: token,
      method: 'PATCH',
      body: { name: 'Roos de Tweede', password: 'second-password' },
    })
    expect(changed.status).toBe(200)
    expect((await login({ ...account, password: 'second-password' })).user.name).toBe(
      'Roos de Tweede',
    )

    const resetToken = await payload.forgotPassword({
      collection: 'users',
      data: { email: account.email },
      disableEmail: true,
    })
    const reset = await rest('/users/reset-password', {
      method: 'POST',
      body: { token: resetToken, password: 'third-password' },
    })
    expect(reset.status).toBe(200)
    const third = { ...account, password: 'third-password' }
    expect((await login(third)).user.id).toBe(user.id)

    for (let attempt = 0; attempt < 5; attempt++) {
      await expect(login({ ...account, password: 'wrong-guess' })).rejects.toThrow()
    }
    await expect(login(third)).rejects.toThrow(/locked/i)
  })
})

describe('the admin password from ADMIN_PASSWORD', () => {
  const PRIVATE = 'correct-horse-battery-staple'
  const PUBLIC_ADMIN = SEED_USERS.admin

  it('reads the variable, and takes the public password for no password', () => {
    expect(privateAdminPassword({})).toBeNull()
    expect(privateAdminPassword({ ADMIN_PASSWORD: '' })).toBeNull()
    expect(privateAdminPassword({ ADMIN_PASSWORD: PUBLIC_ADMIN.password })).toBeNull()
    expect(privateAdminPassword({ ADMIN_PASSWORD: PRIVATE })).toBe(PRIVATE)
  })

  it('without the variable changes nothing and warns once that the admin login is public', async () => {
    const warn = vi.spyOn(payload.logger, 'warn')
    try {
      await applyAdminPassword(payload, {})
      await applyAdminPassword(payload, {})
      const warnings = warn.mock.calls.filter(([message]) =>
        String(message).includes('admin login is public'),
      )
      // The seed in beforeAll has warned for this instance already.
      expect(warnings.length).toBeLessThanOrEqual(1)
      expect((await login(PUBLIC_ADMIN)).user.role).toBe('admin')
    } finally {
      warn.mockRestore()
    }

    expect(adminLoginIsPublic({})).toBe(true)
    expect(configuredDemoAccounts({}).map((a) => a.role)).toEqual([
      'member',
      'member',
      'member',
      'staff',
      'viewer',
      'admin',
    ])
    // DEMO_LOGIN_PICKER_ADMIN still leaves a public admin out of the picker.
    expect(adminLoginIsPublic({ DEMO_LOGIN_PICKER_ADMIN: 'false' })).toBe(false)
  })

  it('warns on the first start of a database whose admin has the public password', async () => {
    // A fresh logger spy on a payload the function has not seen: the instance is what it
    // remembers, so a copy of it counts as a new start.
    const warn = vi.fn()
    const fresh = Object.create(payload, {
      logger: { value: { ...payload.logger, warn, info: vi.fn() } },
    }) as Payload
    await applyAdminPassword(fresh, {})
    await applyAdminPassword(fresh, {})
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toContain('The admin login is public')
    expect(String(warn.mock.calls[0][0])).toContain('ADMIN_PASSWORD')
  })

  it('gives the admin that password, ends its sessions and refuses the public one', async () => {
    const open = await login(PUBLIC_ADMIN)
    expect((await rest('/users/me', { jwt: open.token })).body).toContain(PUBLIC_ADMIN.email)

    const logged: string[] = []
    const capture = (...args: unknown[]) => void logged.push(JSON.stringify(args))
    const info = vi.spyOn(payload.logger, 'info').mockImplementation(capture)
    const warn = vi.spyOn(payload.logger, 'warn').mockImplementation(capture)
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(capture)
    try {
      await applyAdminPassword(payload, { ADMIN_PASSWORD: PRIVATE })
    } finally {
      info.mockRestore()
      warn.mockRestore()
      consoleLog.mockRestore()
    }
    // It says that it happened and never what the password is.
    expect(logged.join('\n')).toContain('was set from ADMIN_PASSWORD')
    expect(logged.join('\n')).not.toContain(PRIVATE)

    await expect(login(PUBLIC_ADMIN)).rejects.toThrow()
    const res = await rest('/users/login', { method: 'POST', body: PUBLIC_ADMIN })
    expect(res.status).toBe(401)
    expect((await login({ email: PUBLIC_ADMIN.email, password: PRIVATE })).user.role).toBe('admin')
    // The session that was opened with the public password is over.
    const me = JSON.parse((await rest('/users/me', { jwt: open.token })).body) as { user: unknown }
    expect(me.user).toBeNull()
    // The other accounts are as they were.
    for (const account of SHARED) expect((await login(account)).user.email).toBe(account.email)
  })

  it('takes the admin off the login page and the admin panel’s login hint', async () => {
    const env = { ADMIN_PASSWORD: PRIVATE }
    expect(adminLoginIsPublic(env)).toBe(false)
    const accounts = await getDemoAccounts(payload, env)
    expect(accounts.map((a) => `${a.name}, ${a.kind}`)).toEqual([
      'Mara Visser, member',
      'Jonas de Wit, member',
      'Lotte Smit, member',
      'Noor Hendriks, instructor, admin panel',
      'Pim Jansen, admin panel, read-only',
    ])
    expect(JSON.stringify(accounts)).not.toContain(PUBLIC_ADMIN.password)
    expect(JSON.stringify(accounts)).not.toContain(PRIVATE)
    // Whatever the other switch says.
    expect(
      (await getDemoAccounts(payload, { ...env, DEMO_LOGIN_PICKER_ADMIN: 'true' })).map(
        (a) => a.role,
      ),
    ).toEqual(['member', 'member', 'member', 'staff', 'viewer'])
    expect(await getDemoAccounts(payload, { ...env, DEMO_LOGIN_PICKER: 'false' })).toEqual([])
  })

  it('is applied again after the demo data is seeded again', async () => {
    const previous = process.env.ADMIN_PASSWORD
    process.env.ADMIN_PASSWORD = PRIVATE
    try {
      // The seed recreates the admin with the public password, as a reset of the demo does.
      await seed(payload)
      await expect(login(PUBLIC_ADMIN)).rejects.toThrow()
      expect((await login({ email: PUBLIC_ADMIN.email, password: PRIVATE })).user.role).toBe(
        'admin',
      )
    } finally {
      if (previous === undefined) delete process.env.ADMIN_PASSWORD
      else process.env.ADMIN_PASSWORD = previous
    }
  })

  it('keeps a password that was set when the variable is taken away again', async () => {
    await applyAdminPassword(payload, {})
    await expect(login(PUBLIC_ADMIN)).rejects.toThrow()
    expect((await login({ email: PUBLIC_ADMIN.email, password: PRIVATE })).user.role).toBe('admin')
  })

  it('says so when there is no admin account to give the password to', async () => {
    const admin = await payload.find({
      collection: 'users',
      where: { email: { equals: PUBLIC_ADMIN.email } },
    })
    await payload.update({
      collection: 'users',
      id: admin.docs[0].id,
      data: { role: 'member' },
    })
    const warn = vi.spyOn(payload.logger, 'warn').mockImplementation(() => {})
    try {
      await applyAdminPassword(payload, { ADMIN_PASSWORD: 'another-password-1' })
      expect(String(warn.mock.calls[0]?.[0])).toContain('there is no admin account')
      expect(JSON.stringify(warn.mock.calls)).not.toContain('another-password-1')
    } finally {
      warn.mockRestore()
      await payload.update({ collection: 'users', id: admin.docs[0].id, data: { role: 'admin' } })
    }
  })
})
