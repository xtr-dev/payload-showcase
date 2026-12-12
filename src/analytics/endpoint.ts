import type { Endpoint } from 'payload'

import { eventFilterFor, getExperimentReport, isRange, listExperiments } from './results'

/**
 * `GET /api/experiment-events/results`: the numbers of the experiment results view as JSON.
 *
 * - without `experiment`: `{ experiments: string[] }`, the names there are results for;
 * - with `experiment=<name>` and optionally `range=7|30|all`: that experiment's report
 *   (`ExperimentReport` in ./results.ts).
 *
 * It answers with aggregates only, never with an event or a visitor id, and counts the events
 * the caller may read in the collection: all of them for an admin, the seeded ones for the
 * read-only viewer. Everyone else gets 403.
 */
export const resultsEndpoint: Endpoint = {
  path: '/results',
  method: 'get',
  handler: async (req) => {
    const filter = await eventFilterFor(req)
    if (!filter) {
      return Response.json(
        { errors: [{ message: 'You are not allowed to perform this action.' }] },
        { status: 403 },
      )
    }
    const params = new URL(req.url ?? '', 'http://localhost').searchParams
    const experiment = params.get('experiment')
    if (!experiment) {
      return Response.json({ experiments: await listExperiments(req.payload, { filter }) })
    }
    const range = params.get('range')
    if (range !== null && !isRange(range)) {
      return Response.json({ errors: [{ message: 'range is 7, 30 or all.' }] }, { status: 400 })
    }
    return Response.json(
      await getExperimentReport(req.payload, experiment, { filter, range: range ?? undefined }),
    )
  },
}
