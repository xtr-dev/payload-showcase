import { getPayloadClient } from '@/lib/payload'

/**
 * Health check for containers and load balancers: `GET /api/health`.
 *
 * Answers 200 only when Payload has started and a query on the database succeeds, so it fails
 * while the server boots, when the database file cannot be opened and when it has no tables. It
 * runs one `count` and returns no data. It does not prove that every table matches the code:
 * in the Docker image, docker/prepare-data.mjs checks that before the server starts.
 *
 * The route is more specific than Payload's `/api/[...slug]` catch-all, so Next.js picks it first.
 */
export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

export async function GET(): Promise<Response> {
  try {
    const payload = await getPayloadClient()
    await payload.count({ collection: 'users', overrideAccess: true })
    return Response.json({ status: 'ok' }, { headers })
  } catch (error) {
    console.error('Health check failed:', error)
    return Response.json({ status: 'unavailable' }, { status: 503, headers })
  }
}
