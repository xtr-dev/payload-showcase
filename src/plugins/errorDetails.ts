import type { AfterErrorHook, Plugin } from 'payload'

/** What Payload's own errors (`APIError` and its subclasses) carry, read without their class. */
interface PayloadErrorShape {
  data?: unknown
  isOperational?: unknown
  message?: unknown
  name?: unknown
}

/**
 * Puts `name` and `data` back into a REST error response that Payload sent without them.
 *
 * Payload adds both to the response only when the error is `instanceof` its `ValidationError`
 * or `APIError`. A production build holds several copies of the `payload` package, one per
 * Next.js server layer: one for `src/instrumentation.ts`, one for route handlers and one for
 * pages. The Payload instance is shared between them, so its operations throw the error class
 * of the copy that created the instance (the instrumentation's), while the REST route formats
 * the error with its own copy and does not recognise it. The response then has the message
 * only, and an admin form shows a toast without marking the invalid field
 * (https://github.com/payloadcms/payload/issues/18420).
 *
 * The hook recognises a Payload error by `isOperational`, which the base class of every copy
 * sets, as Payload 4 does itself. It leaves a response alone that already has `data`, and one
 * whose message Payload replaced because the error is not public.
 */
export const restoreErrorDetails: AfterErrorHook = ({ error, result }) => {
  const thrown = error as PayloadErrorShape
  if (thrown?.isOperational !== true) return
  const { data } = thrown
  if (!data || typeof data !== 'object') return

  const first = result?.errors?.[0]
  if (!result || !first || result.errors.length !== 1) return
  if (first.data || first.message !== thrown.message) return

  return {
    response: {
      ...result,
      errors: [
        {
          name: String(thrown.name),
          data: data as Record<string, unknown>,
          message: first.message,
        },
      ],
    },
  }
}

/** Registers `restoreErrorDetails` for every REST error, after the hooks that are already set. */
export const errorDetails: Plugin = (config) => ({
  ...config,
  hooks: {
    ...config.hooks,
    afterError: [...(config.hooks?.afterError ?? []), restoreErrorDetails],
  },
})
