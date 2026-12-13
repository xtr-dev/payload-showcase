import type { Endpoint } from 'payload'

import { eventFilterFor, getExperimentOverview, getExperimentReport, isRange } from './results'

/**
 * `GET /api/experiment-events/results`: the numbers of the experiment results view as JSON.
 *
 * - without `experiment`: `{ experiments, overview }`. `experiments` holds the names there are
 *   results for, sorted. `overview` holds each one's state, totals and statistics
 *   (`ExperimentSummary` in ./results.ts) in the order the view lists them;
 * - with `experiment=<name>`: that experiment's report with its numbers per day
 *   (`ExperimentReport`).
 *
 * `range=7|30|all` sets the period for both; without it the whole experiment is counted.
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
    const range = params.get('range')
    if (range !== null && !isRange(range)) {
      return Response.json({ errors: [{ message: 'range is 7, 30 or all.' }] }, { status: 400 })
    }
    const experiment = params.get('experiment')
    if (!experiment) {
      const overview = await getExperimentOverview(req.payload, {
        filter,
        range: range ?? undefined,
      })
      return Response.json({
        experiments: overview.map((summary) => summary.experiment).sort(),
        overview,
      })
    }
    return Response.json(
      await getExperimentReport(req.payload, experiment, { filter, range: range ?? undefined }),
    )
  },
}
