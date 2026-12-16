'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useSyncExternalStore, type FormEvent } from 'react'

import { Alert, Button, SelectField, TextField } from '@/components/ui'
import type { DemoAccount } from '@/lib/demoAccounts'

type PayloadError = {
  errors?: Array<{ message?: string; data?: { errors?: Array<{ message?: string }> } }>
}

const errorMessage = async (res: Response, fallback: string): Promise<string> => {
  const body = (await res.json().catch(() => ({}))) as PayloadError
  const first = body.errors?.[0]
  return first?.data?.errors?.[0]?.message ?? first?.message ?? fallback
}

const login = (email: string, password: string) =>
  fetch('/api/users/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })

const linkClass = 'font-semibold text-clay hover:underline'

const noSubscription = () => () => {}

/**
 * False on the server and until React has attached the event handlers. A submit button that is
 * disabled until then cannot be pressed too early, which would submit the form natively and
 * reload the page instead of signing in.
 */
const useHydrated = () =>
  useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  )

/**
 * Sign-in for the demo: the visitor chooses one of the seeded accounts and is logged in through
 * Payload's login endpoint with that account's seeded password, as if they had typed it.
 *
 * `next` is where members go afterwards and `adminNext` where the admin, the instructor and the
 * read-only viewer go, whose work is in the admin panel. `initial` is the email of the account
 * the dropdown starts on, when a link asked for one. `manualHref` leads
 * to the email and password form, for accounts a visitor registered and for a deployment where a
 * seeded password no longer works.
 */
export const DemoAccountPicker = ({
  accounts,
  initial,
  next,
  adminNext,
  manualHref,
  registerHref,
}: {
  accounts: DemoAccount[]
  initial?: string
  next: string
  adminNext: string
  manualHref: string
  registerHref: string
}) => {
  const router = useRouter()
  const hydrated = useHydrated()
  const [email, setEmail] = useState(
    (accounts.find((a) => a.email === initial) ?? accounts[0]).email,
  )
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const account = accounts.find((a) => a.email === email) ?? accounts[0]

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setPending(true)
    setError(null)
    const res = await login(account.email, account.password)
    if (!res.ok) {
      setError(
        res.status === 401
          ? `Signing in as ${account.name} did not work, because the password of this demo account has been changed on this site.`
          : await errorMessage(res, `Signing in as ${account.name} failed.`),
      )
      setPending(false)
      return
    }
    router.push(account.role === 'member' ? next : adminNext)
    router.refresh()
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <SelectField
        id="account"
        label="Demo account"
        value={account.email}
        onChange={(e) => {
          setEmail(e.target.value)
          setError(null)
        }}
        hint={account.about}
      >
        {accounts.map((a) => (
          <option key={a.email} value={a.email}>
            {a.name}, {a.kind}
          </option>
        ))}
      </SelectField>
      {error && (
        <Alert tone="danger">
          {error}{' '}
          <Link href={manualHref} className="font-semibold underline">
            Sign in with an email and password
          </Link>{' '}
          instead.
        </Alert>
      )}
      <Button type="submit" size="lg" className="w-full" disabled={pending || !hydrated}>
        {pending ? 'Signing in…' : `Sign in as ${account.name.split(' ')[0]}`}
      </Button>
      <p className="text-center text-ink-soft">
        <Link href={manualHref} className={linkClass}>
          Sign in with another account
        </Link>{' '}
        or{' '}
        <Link href={registerHref} className={linkClass}>
          create your own
        </Link>
        .
      </p>
    </form>
  )
}

/**
 * The email and password form. `demoHref` is the way back to the demo account picker; leave it
 * out where the picker is switched off.
 */
export const LoginForm = ({ next, demoHref }: { next: string; demoHref?: string }) => {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setPending(true)
    setError(null)
    const form = new FormData(e.currentTarget)
    const res = await login(String(form.get('email')), String(form.get('password')))
    if (!res.ok) {
      setError(
        res.status === 401
          ? 'That email and password don’t match an account.'
          : await errorMessage(res, 'Sign-in failed.'),
      )
      setPending(false)
      return
    }
    router.push(next)
    router.refresh()
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5" noValidate={false}>
      <TextField id="email" label="Email" type="email" autoComplete="email" required />
      <TextField
        id="password"
        label="Password"
        type="password"
        autoComplete="current-password"
        required
      />
      {error && <Alert tone="danger">{error}</Alert>}
      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? 'Signing in…' : 'Sign in'}
      </Button>
      <p className="text-center text-ink-soft">
        New here?{' '}
        <Link
          href={`/register?next=${encodeURIComponent(next)}`}
          className="font-semibold text-clay hover:underline"
        >
          Create an account
        </Link>
      </p>
      {demoHref && (
        <p className="text-center text-ink-soft">
          <Link href={demoHref} className={linkClass}>
            Back to the demo accounts
          </Link>
        </p>
      )}
    </form>
  )
}

export const RegisterForm = ({ next }: { next: string }) => {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setPending(true)
    setError(null)
    const form = new FormData(e.currentTarget)
    const email = String(form.get('email'))
    const password = String(form.get('password'))
    const res = await fetch('/api/users', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: form.get('name'), email, password }),
    })
    if (!res.ok) {
      setError(await errorMessage(res, 'We couldn’t create your account.'))
      setPending(false)
      return
    }
    const loggedIn = await login(email, password)
    if (!loggedIn.ok) {
      router.push('/login')
      return
    }
    router.push(next)
    router.refresh()
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <TextField id="name" label="Your name" autoComplete="name" required />
      <TextField id="email" label="Email" type="email" autoComplete="email" required />
      <TextField
        id="password"
        label="Password"
        type="password"
        autoComplete="new-password"
        minLength={8}
        hint="At least 8 characters."
        required
      />
      {error && <Alert tone="danger">{error}</Alert>}
      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? 'Creating account…' : 'Create account'}
      </Button>
      <p className="text-center text-ink-soft">
        Already a member?{' '}
        <Link
          href={`/login?next=${encodeURIComponent(next)}`}
          className="font-semibold text-clay hover:underline"
        >
          Sign in
        </Link>
      </p>
    </form>
  )
}
