import type { AfterErrorHook } from 'payload'
import { describe, expect, it } from 'vitest'

import { restoreErrorDetails } from '@/plugins/errorDetails'

/**
 * `restoreErrorDetails` on its own. In a production build the REST route receives an error
 * whose class comes from another copy of `payload` than its own, which no Vitest run has. The
 * tests therefore hand the hook what the route hands it in that case: an error that is not an
 * instance of this process's `ValidationError`, and the response Payload made of it.
 * tests/e2e/site.e2e.spec.ts checks the real responses of the production build.
 */

type HookArgs = Parameters<AfterErrorHook>[0]

/** Has the fields Payload's `ValidationError` sets, without being one. */
class ErrorOfAnotherCopy extends Error {
  data: unknown = {
    collection: 'workshops',
    errors: [{ label: 'Title', message: 'This field is required.', path: 'title' }],
  }
  isOperational = true
  status = 400
  constructor(message: string) {
    super(message)
    this.name = 'ValidationError'
  }
}

const run = (error: Error, result: HookArgs['result']) =>
  restoreErrorDetails({ error, result } as HookArgs)

describe('restoreErrorDetails', () => {
  it('adds the name and the data that Payload left out', async () => {
    const error = new ErrorOfAnotherCopy('The following field is invalid: Title')
    const result = await run(error, { errors: [{ message: error.message }] })
    expect(result).toEqual({
      response: {
        errors: [{ name: 'ValidationError', data: error.data, message: error.message }],
      },
    })
  })

  it('leaves a response that already has its data', async () => {
    const error = new ErrorOfAnotherCopy('The following field is invalid: Title')
    const complete = {
      errors: [{ name: 'ValidationError', data: { errors: [] }, message: error.message }],
    }
    expect(await run(error, complete)).toBeUndefined()
  })

  it('leaves the message Payload wrote over an error that is not public', async () => {
    const error = new ErrorOfAnotherCopy('connection string with a password in it')
    expect(await run(error, { errors: [{ message: 'Something went wrong.' }] })).toBeUndefined()
  })

  it('leaves an error that is not Payload’s, and one without data', async () => {
    const plain = Object.assign(new Error('boom'), { data: { secret: true } })
    expect(await run(plain, { errors: [{ message: 'boom' }] })).toBeUndefined()

    const withoutData = new ErrorOfAnotherCopy('Not found')
    withoutData.data = null
    expect(await run(withoutData, { errors: [{ message: 'Not found' }] })).toBeUndefined()
  })
})
