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
- **The first version was correct and showed nothing.** It had a table of totals, a paragraph on
  what they support and two charts of counts per day, for one experiment whose answer was "no
  difference". A reader could not tell in a glance what the page was for. The page now puts the
  answer first, as one sentence, and everything else is there to check it.
- **Counts per day do not show an experiment. The rate so far does.** Two lines of 20 to 60
  visitors a day cross each other and say nothing about conversion. The conversion rate up to
  each day, with its 95% interval as a band, shows the bands start wide, narrow, and move apart
  or stay on top of each other. The visitors per day stay as a small chart, and that one earns
  its place in the split mismatch, where one line drops on the day the tracking broke.
- **The cumulative series needs one more number from the database**: the new visitors per day,
  which is not the exposures per day. With the cohort rule the days add up to the totals, so
  the running totals can be added outside the database and still end at its summary.
- **The first days must not set the scale.** One conversion among three visitors has an interval
  that reaches 79%. The chart fits its axis to the bands from the day every variant has the 100
  visitors a comparison needs, cuts off what is wider, and says that it did.
- **The default period is the whole experiment.** With a default of 30 days an experiment that
  runs longer loses its first visitors from the verdict, one day at a time, and the verdict can
  flip without new data. A period is a tool for looking at a slice, and a slice of 7 days is
  itself a way of peeking: the seeded homepage test shows +10 points in its last week.
- **A window must not open before the experiment.** The 30-day window drew an empty day in front
  of a 28-day history, so the same data started on 13 November in one period and on 14 November
  in another. The days of a report now start at the first exposure.
- **A split mismatch has to take the place of the verdict.** The seeded example records twice
  the control's conversion rate, and a comparison would report a clear gain. The cause is
  variant B losing exposures of visitors who do not convert. So the page leads with the
  warning, shows each variant's share of the traffic where the rates would be, and makes no
  comparison at all.
- **"Too few visitors" needs its own picture.** Two rates of 5% and 19% from 39 and 36 visitors
  look like a result when they are printed large. Below the threshold the page prints the
  visitors collected so far with a meter, and the rates small with their intervals.
- **Several experiments need a list that already answers.** Each entry has the state (running or
  stopped, days, visitors), a one-line verdict and a small picture of what it rests on: the two
  intervals, the meter, or the two splits. It needs a summary per experiment without the daily
  series (`getExperimentOverview`), which costs two grouped queries each. Running experiments
  come first, then the one with the most visitors; that one opens by default.
- **An experiment needs a start and an end of its own.** "Running for 29 days" and "stopped
  after 14 days" come from the first exposure and the last event, whatever period is shown, and
  a stopped experiment's charts end at its last event. The flag only says on or off: when an
  experiment started, and when it was stopped, should be stored and not inferred.
- **A chart drawn on the server cannot be scaled to a phone.** Scaled down, its labels are 6px
  high. Each chart is rendered twice with its own geometry and a container query picks one.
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

The prototype reads raw events on every page view, and with several experiments it does so for
each of them to build the list. That was measured only on the seeded 3,277 rows. A rollup table (experiment, day, variant, exposures, new visitors, conversions) written by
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
the single comparison is trusted. A charting dependency, while three small charts are all there
is. A verdict over a sliding window as the default view.
