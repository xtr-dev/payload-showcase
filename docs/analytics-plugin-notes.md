# Notes for an analytics plugin

The showcase has a prototype of experiment statistics: `src/analytics/`, the admin page in
`src/components/admin/experiments/` and the seed in `src/seed/experimentEvents.ts`
([Experiment results](ARCHITECTURE.md#experiment-results) describes the code). These notes say
what building it taught and what a separate plugin should look like. Nothing below is built
unless it says so.

## What the prototype taught

- **Evaluating a flag is not an exposure.** `/showcase` asks for the visitor's `home-hero`
  variant to print it in a debug panel, without showing the hero. A hook that fires on every
  evaluation would count those visitors as exposed. The site records an exposure from the
  browser, when the hero has rendered.
- **Exposures and visitors were the same number.** The site stores one exposure per visitor, so
  the two columns are equal today. Deduplicating when writing costs a read before every insert
  and throws away return visits. The counting rules in `src/analytics/types.ts` deduplicate when
  reading, so they hold for either kind of data.
- **A rate needs a cohort rule.** "Conversions in the period over visitors in the period" can
  exceed 100% and does not add up over days. Counting a visitor in the period of its first
  exposure, and a conversion only for such a visitor, keeps conversions at or below visitors and
  makes the days sum to the total.
- **The current day is always incomplete**, so every line chart ended in a drop. The lines now
  stop at yesterday and today is an open dot.
- **Aggregates bypass Payload's access control.** A raw `GROUP BY` does not go through the
  collection's `read` rule. The prototype asks that rule and recognises two answers (everything,
  or demo data only) and refuses any other.
- **The variant is worked out again at conversion time.** When weights change during an
  experiment, a visitor can convert under another variant than it saw. The prototype drops such
  a conversion; the cause is not visible on the page other than through the split check.
- **Payload serves a custom admin view to anyone**, signed in or not, with the panel's menu
  around it. The first version of the page relied on Payload to turn members away and an e2e
  test showed it open to an anonymous visitor. The view now redirects by itself.
- **Payload cannot put a custom view in a menu group.** The link is injected next to its
  neighbour from `afterNavLinks`, by DOM id.
- **A new index stopped the Docker image** on a kept database until `docker/prepare-data.mjs`
  learned to create plain indexes. Payload names a compound index after its fields only
  (`experiment_type_createdAt_idx`), without the table, and SQLite index names are global. Two
  collections with the same compound index would probably collide; this was not tried.

## Plugin boundary

Moves to the plugin: the events collection, an ingestion endpoint and a server function
`track()`, the `ExperimentAggregator` implementations, the statistics and wording modules
(`stats.ts` and `wording.ts` move unchanged), the report builder, the JSON endpoint and the admin
view with its charts.

Stays in the host: which user actions are conversions, the visitor id (cookie, consent), the
access rule for events and results, seed data, and where the view sits in the menu.

## Event shape

```ts
{
  name: string // 'exposure', 'conversion', 'order.paid'
  experiment?: string // flag name
  variant?: string
  subject: string // the id that was bucketed
  subjectKind: 'visitor' | 'user'
  value?: number // an amount, for revenue per visitor
  occurredAt: string // may differ from createdAt for late events
  properties?: Record<string, unknown>
}
```

Store the assignment once, in a table with one row per experiment and subject (variant, first
seen). It is the deduplication key, the cohort for every rate, and it fixes the weight-change
problem: a conversion is credited to the stored variant.

## `onExposure` for payload-feature-flags

```ts
payloadFeatureFlags({
  onExposure?: (args: {
    flag: string
    variant: string | null // null for an on/off flag or a rollout
    enabled: boolean
    subject: string
    source: 'server' | 'client'
    req?: PayloadRequest
    payload: Payload
  }) => void | Promise<void>,
})
```

- It fires only when the caller asks: `getUserVariant(flag, id, payload, { expose: true })`, and
  a `trackExposure` option on the client hooks that posts to a plugin endpoint.
- It runs outside the plugin's cross-request cache, which would otherwise swallow most calls.
- It is not awaited and its errors are logged, so tracking cannot break a page.
- The feature-flags plugin stores nothing. The analytics plugin supplies the handler.

## Conversions from billing, ecommerce and mailing

Each plugin already has the moment: a payment that succeeds, an order that is paid, an email
that is sent. The analytics plugin would offer `track(payload, event)` and small adapters that
call it from those plugins' hooks. The open problem is identity. Experiments bucket on a visitor
cookie; a payment webhook knows a user or an order and has no cookie. The visitor id has to be
written on the cart, order or payment when the visitor creates it, and that stored link is
personal data.

## Aggregation per database

- **SQLite** (built): timestamps are UTC text, the day is `substr(created_at, 1, 10)`, and days
  are UTC because SQLite has no time zone data.
- **Postgres**: the same two queries with `date_trunc('day', created_at AT TIME ZONE $zone)`, so
  days can follow the site's zone. Table and schema names come from the adapter, not from
  literals.
- **MongoDB**: a pipeline of `$match`, `$group` on variant and subject with `$min` of the date,
  then `$group` on `$dateTrunc` with a `timezone`. It needs the same compound index.
- All three need the reader's `Where` turned into the query. Both adapter families have a query
  builder for that; using it ties the plugin to adapter internals.

## Rollups, retention, volume

The prototype reads raw events on every page view. That was measured only on the seeded 1,472
rows. A rollup table (experiment, day, variant, exposures, new visitors, conversions) written by
a job makes the page independent of the event count; the cohort rule is what makes its rows
additive. With rollups and the assignment table, raw events can be deleted after a set number of
days, and assignments when an experiment ends. Writes are the limit on SQLite, which has one
writer: an event per page view is a different load from an event per visitor.

## Privacy questions

- The event holds a random cookie id and no account. The cookie is set on the first page view,
  before any consent. Whether that is allowed without consent depends on the site.
- Feeding purchases in as conversions links a visitor id to an order, and so to a person.
  Consent, a way to erase a subject's events, and a retention period then become requirements.
- Should the plugin hash or rotate subject ids, so that an export of events cannot be joined to
  anything?
- The read-only viewer rule (demo data only) is the showcase's own. The plugin needs an option
  for "which events may this user count".

## What I would not build

A winner badge or automatic stopping. Sequential testing, until someone needs to stop early and
accepts its cost. Funnels, sessions and page analytics. Per-visitor timelines. Segments, before
the single comparison is trusted. A charting dependency, while two line charts and an interval
plot are all there is.
