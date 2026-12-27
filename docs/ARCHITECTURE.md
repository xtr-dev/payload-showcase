# Architecture

## Layout

```
src/
  payload.config.ts          collections, globals, plugins
  instrumentation.ts         boots Payload with its job crons when the Next.js server starts
  access/                    shared access helpers (isAdmin, adminOrSelf, publishedOrAdmin, ...)
  analytics/                 experiment results: statistics, counting in SQLite, report, endpoint
  collections/               Users, Media, Workshops, Sessions, Bookings, MembershipPlans
  globals/                   Home (homepage content, incl. hero variant B), SiteSettings
  plugins/                   one file per xtr-dev plugin, see below
  seed/                      core.ts (site data), <plugin>.ts, data.ts (logins, content), photos.ts + photos/ (photographs, see CREDITS.md), art.ts (SVG art)
  lib/                       payload client, auth, demoAccounts.ts, formatting, flags.ts, checkout.ts, shop.ts
  styles/tokens.css          design tokens (single source of truth)
  components/ui/             Button, Card, Badge, Field, Alert, Container, SectionHeading, MediaImage
  components/{layout,workshops,booking,membership,auth,shop}/
  app/(frontend)/            the public site and account area
  app/(payload)/             Payload admin and API (generated; don't edit)
  app/api/health/            health check used by the Docker image
docker/                      container entrypoint and the data check that runs before the server
tests/
  helpers/                   payload.ts (Local API on temp SQLite), e2e.ts (sign-in helpers)
  int/*.int.spec.ts          Vitest
  e2e/*.e2e.spec.ts          Playwright
```

## Data model

- **users**: auth. `role` is `admin`, `staff`, `viewer` or `member`; only admins can set it, so
  self-registration always yields a member. What a member of staff may do comes from
  payload-permissions; see [Staff and permissions](#staff-and-permissions). The membership fields (`membershipPlan`,
  `membershipStatus`, `membershipRenewsAt`) are admin/server-only, and belong to the payments
  from before memberships were subscriptions: a membership is a subscription. Admins, staff and the viewer
  can open `/admin`; see [The read-only viewer](#the-read-only-viewer) for what the viewer can do there.
  The seeded members, the instructor and the viewer are shared by every visitor of the demo, so nobody but an
  admin can change their name, email or password, "forgot password" is refused for them, and
  failed logins do not lock them (`src/collections/Users.ts`).
- **workshops**: drafts enabled. The public reads published ones only. `price` is in cents (EUR).
- **sessions**: a workshop plus `startsAt`; `seatsLeft` defaults to the workshop capacity. The
  public can read sessions of published workshops.
- **bookings**: `member`, `session`, `workshop` (copied), `status`
  (`pending | paid | cancelled | refunded`), `amount` (cents, copied from the workshop),
  `currency`, `reference` (`KC-…`). Members create bookings for themselves only; hooks force the
  member, price and `pending` status, block full, past and duplicate bookings, and keep
  `seatsLeft` in sync (pending/paid hold a seat). Members read only their own; updates are
  admin-only, so plugins change status with `overrideAccess` (the default for the Local API).
- **membership-plans**: public read.
- **prices**, **subscriptions**: added by payload-subscriptions (see [Memberships](#memberships)).
  Each plan has one monthly price. Members read their own subscriptions; nobody writes them
  through the API.
- **products**, **categories**, **carts**, **coupons**, **orders**: added by payload-ecommerce (see
  "Shop" below). Amounts are integer cents including 21% VAT, like everywhere else on the site.
- Globals: **home**, **site-settings**. The site settings hold the site name, the tagline, the
  announcement bar, the opening hours, the social links and two page images. They have no
  contact details: the studio is fictional, so the site prints no postal address, phone number
  or contact email for it, in the footer or in an email.

There are no migrations. The schema is pushed in development/test (`pnpm seed`, `pnpm dev`, Vitest).
E2E and CI seed the database in development mode first, then run `next start` against it. A plugin
upgrade that adds or drops a column (billing 0.7 added `discount_amount` to invoices, automation
0.6 `discard_run_when` to workflows, automation 0.7 dropped `position` from workflow steps, billing
0.8 dropped the `payments_rels` table when `payment.refunds` became a join, automation 0.8 added
the nullable `run_as` columns to workflows and workflow runs, ecommerce 0.4 added
`checkout_claimed_at` to carts, ecommerce 0.6 added `title` to `carts_items`, mailing 0.14
dropped the `emails_rels` table when an email's `jobs` became a virtual field, billing 0.17 added
the tables `billing_sequences`, `invoices_tax_breakdown` and `refunds_tax_breakdown` and columns
on invoices, invoice lines, payments and refunds, billing 0.18 added the table
`billing_upgrade_steps`), or a change to
the site's own fields (the site settings lost their `contact` group, three columns), therefore needs no
step here; a deployment that keeps its database
has to change the schema itself before the new build serves requests, because `next start` does
not push it. For ecommerce 0.4 and 0.6 that is one statement each. Without them every page answers
500, because the header reads the visitor's cart:

```sh
sqlite3 kiln.db 'ALTER TABLE carts ADD COLUMN checkout_claimed_at text;'
sqlite3 kiln.db 'ALTER TABLE carts_items ADD COLUMN title text;'
```

The Docker image runs these itself; see below.

A local `kiln.db` from
before such an upgrade is brought up to date on the next start; when a dropped table still has rows
(`payments_rels` does if a payment was refunded), or a dropped column still has values (the
`contact_email` and `contact_address` columns of `site_settings` do), the push asks in the
terminal of `pnpm dev` to confirm the data loss first, and no page loads until it is answered.
Answer yes (the refunds themselves are kept, and the contact details are meant to go), or delete
the database files and seed again.

The Docker image cannot push a schema either: it runs the production server. Its build runs
`pnpm seed` in development mode and ships the resulting database and media as a template.
`docker/prepare-data.mjs` runs before the server in the container. It copies the template to the
data volume when there is no database, and on later starts compares the tables, columns and
indexes of the database on the volume with the template's. A column the template has and the
volume lacks is added in place when no stored row can be affected: the table exists and the column
is optional and not a relationship, like the two columns above. An index the volume lacks is
created when it is not unique and its columns exist, like the one on `experiment_events` that
the experiment results query by. A table the volume has and the template lacks is dropped when it
holds no row: an upgrade that stops using a table leaves it behind, as mailing 0.14 does with
`emails_rels`, and the site never reads it. Dropping it, and not leaving it, gives the volume
the template's schema again, so later starts compare equal. A column the volume has and the
template's table lacks is dropped when no row has a value in it, after the indexes that name it.
The three `contact_*` columns of `site_settings` are dropped even with values, which the log
then names: they held the studio's address and contact email, and removing those from the site
is why the fields went (`RETIRED_COLUMNS` in the script). All four happen with every value of
`ON_SCHEMA_CHANGE`. Any other unused column that has values is kept and reported with the number
of rows, like a table with rows. A table that is no longer used and has rows is kept and reported with its
row count, because the rows may be the only copy of something: `fail` stops the container, and
`ignore` starts on it without harm. For any other difference it logs
each one and, depending on `ON_SCHEMA_CHANGE`, stops the container (the default), reseeds from
the template or starts anyway. So after an upgrade that changes the schema the container says
what is missing instead of answering 500 on every page. See "Run with Docker" in the README.
The tables that billing 0.17 added are such a difference: a volume kept from before it stops
the container until it is reseeded (`ON_SCHEMA_CHANGE=reseed`) or the listed tables are added
by hand. So is the `billing_upgrade_steps` table of billing 0.18, for a volume kept from before
that version.
The three columns of billing 0.20 for saved payment methods (`payments.recurring_mode`,
`recurring_customer_id` and `recurring_mandate_id`) are optional, so the script adds them to a
kept volume and no step has to fill them: the site uses no saved payment methods.
`tests/int/docker-data.int.spec.ts` runs the script against small hand-made databases.

A column added this way is empty in the rows that were already there. Where the site needs a
value in it, `upgradeKeptData` (`src/lib/keptData.ts`) fills it when the server starts: the
search text of products (ecommerce 0.7) and the title of permission grants (permissions 0.2,
`titleStoredGrants`, which saves each grant without one so the plugin writes it), and it removes the return token that billing before
0.14 stored in a payment's `providerData`. It also takes the line with the studio's address
and contact email out of the footer of stored mail, which the email layout printed until the
site stopped giving the studio an address (`removeStudioContactFromStoredMail`); the demo
mailbox would otherwise keep showing it. It takes the name of the town out of the line above
the homepage's heading and out of the alt text of the dune photo, where those are still the
texts an earlier seed wrote (`removeTownFromSeededTexts`); the photo keeps its file name. And it
finishes the membership checkouts whose payment failed before
the site cleaned up after such a payment (`repairFailedMembershipCheckouts`): the open invoice
of a declined or cancelled membership payment becomes void, and a member who is still "pending
payment" on a plan while every payment for it failed goes back to no membership. And it runs
the three upgrade steps of billing 0.17 (`repairUnreadableInvoiceFigures`, `trimInvoiceNumbers`,
`linkRecordedPayments`). For a project without migrations the plugin's upgrade guide runs them
from a script with the server stopped, or from `onInit` where nobody can run a script. The site
takes the `onInit` route: a kept Docker volume is upgraded when the container starts, with nobody
there to run a script, and the steps run before the first request is answered, as the trimmed
invoice numbers need. None of the steps changes anything in a database that is already up to
date. Since billing 0.18 the plugin records each run of a step, and its page in the admin panel
(`/admin/billing-upgrade-steps`) lists the steps with their status and last run. The admin may
run a pending step there. The viewer sees the list, and the run endpoint refuses it like every
other write.

The seed dates its data from the moment it runs, which in the image is the build. Each time
`docker/prepare-data.mjs` copies the template, `docker/shift-dates.mjs` moves the dates in the
copy forward by the whole days since the build. It moves every timestamp in every table, and the
session dates and months that the seed wrote out in emails, notifications and payment lines; its
header lists what moves and what does not. It finds timestamps by their stored form, so a new
date field needs no change there. A seed that writes a date into text in a new form does: add
the form to `shift-dates.mjs`. `tests/int/docker-dates-seed.int.spec.ts` runs the shift on a
database made by the real seed and fails when text still names the old date of a session.

An email stores its links as they were rendered, with the site's address in them, and the image
seeds without `NEXT_PUBLIC_SERVER_URL`. So `pointStoredLinksAtSite` (`src/lib/storedLinks.ts`)
runs at every start, after `upgradeKeptData`: when the variable names another address than the
default `http://localhost:3000`, it replaces the default in the `emails` and `mail-outbox`
documents and in the templates' sample variables. It writes past the mailing plugin's hooks and
keeps each document's `updatedAt`. A new collection that stores rendered mail needs a line in
`STORED_LINKS` there. `scripts/docker-smoke.sh` starts a container with the variable and fails
when a seeded email still links to localhost.

## Per-plugin extension points

Each of the seven plugins has its own files, so work on two plugins does not meet in one file.
**Only edit the files for your plugin.** If you need a change in a shared file, keep it minimal
and mention it in your PR.

| Plugin        | Config                                             | Seed                                                       | Tests                                                                                       | Showcase                                           | Site touchpoints (owned)                                                                                                 |
| ------------- | -------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| billing       | `src/plugins/billing.ts`                           | `src/seed/billing.ts`                                      | `tests/int/billing.int.spec.ts`, `tests/e2e/billing.e2e.spec.ts`                            | `src/app/(frontend)/showcase/sections/Billing.tsx` | `src/lib/checkout.ts`, `src/components/billing/*`, `checkout/return`, `account/invoices`, `account/sections/Billing.tsx` |
| subscriptions | `src/plugins/subscriptions.ts`                     | `src/seed/subscriptions.ts`                                | `tests/int/subscriptions.int.spec.ts`                                                       | (none yet)                                         | `src/lib/membership.ts`, `src/components/membership/*`, `account/sections/Membership.tsx`                                |
| mailing       | `src/plugins/mailing.ts`                           | `src/seed/mailing.ts`                                      | `tests/{int,e2e}/mailing.*`                                                                 | `…/sections/Mailing.tsx`                           | `src/app/(frontend)/account/sections/settings/Newsletter.tsx`                                                            |
| notifications | `src/plugins/notifications.ts`                     | `src/seed/notifications.ts`                                | `tests/{int,e2e}/notifications.*`                                                           | `…/sections/Notifications.tsx`                     | `account/sections/Notifications.tsx`, `account/sections/settings/Push.tsx`, `src/components/layout/NotificationBell.tsx` |
| feature-flags | `src/plugins/featureFlags.ts`                      | `src/seed/featureFlags.ts`, `src/seed/experimentEvents.ts` | `tests/{int,e2e}/featureFlags.*`, `tests/int/experiment-*`, `tests/e2e/experimentResults.*` | `…/sections/FeatureFlags.tsx`                      | `src/lib/flags.ts`, `src/components/booking/BookingFlowV2.tsx`, `src/analytics/*`, `src/components/admin/experiments/*`  |
| automation    | `src/plugins/automation.ts`                        | `src/seed/automation.ts`                                   | `tests/{int,e2e}/automation.*`                                                              | `…/sections/Automation.tsx`                        | (workflows live in the seed)                                                                                             |
| ecommerce     | `src/plugins/ecommerce.ts`                         | `src/seed/ecommerce.ts`                                    | `tests/{int,e2e}/ecommerce.*`                                                               | `…/sections/Ecommerce.tsx`                         | `src/lib/shop.ts`, `src/components/shop/*`, `src/app/(frontend)/shop/*`, `account/sections/Orders.tsx`                   |
| permissions   | `src/permissions.ts`, `src/plugins/permissions.ts` | `src/seed/core.ts` (roles, the instructor and her grants)  | `tests/int/staff.int.spec.ts`, `tests/e2e/permissions.e2e.spec.ts`                          | `…/sections/Permissions.tsx`                       | the access of `src/collections/{Workshops,Sessions,Bookings,Users}.ts`, `src/lib/workshopVersion.ts`                     |

### Conventions

- **Config.** `src/plugins/<plugin>.ts` exports a `Plugin[]`. `src/plugins/index.ts` spreads them
  in this order: billing, mailing, notifications, featureFlags, ecommerce, automation (automation is
  last so its triggers can target the others' collections; ecommerce comes after the plugins whose
  collections it adds an `order` relationship to). Don't edit `payload.config.ts`. The site's own start-up work (`src/seed/onInit.ts`: the
  automatic seed, the admin password, data from earlier versions) is registered by `siteOnInit`,
  the last entry of that list, so that it runs after every plugin's `onInit`; an `onInit` in
  the config itself would run before them. Anything that
  isn't a collection (an email adapter, `jobs`, endpoints) can be set from a plugin, which is just
  `(config) => config`. When adding to `config.jobs`, merge rather than overwrite, since mailing and
  automation may both need jobs.
- **Site collections.** Don't edit `src/collections/*`. Add fields or hooks from your plugin file
  with `addFields(slug, fields)` / `extendCollection(slug, fn)` from `src/plugins/utils.ts`, e.g.
  billing adds a `payment` relationship to `bookings`.
- **Env.** Read your env vars in your plugin file, with safe defaults so the app, tests and CI run
  with none set (local test provider, captured mail, no push). Document them in `.env.example`.
- **Stable seams.** `src/lib/flags.ts` (`isEnabled`, `getVariant`) and `src/lib/checkout.ts`
  (`beginBookingCheckout`, `beginMembershipCheckout`) are what the pages call. Keep their
  signatures. The shop's equivalent is `src/lib/shop.ts`.
- **Seed.** `seed<Plugin>(payload, ctx, { reset })` runs after the core seed and gets the seeded
  users, workshops, sessions, bookings and plans in `ctx`. It must work on an empty database and
  clear its own collections when `reset` is true.
- **Showcase.** Each plugin has a section on `/showcase`, inside the `ShowcaseSection` frame,
  which gives all seven the same parts: a heading block (package, version, a summary of two or
  three lines, one line on what the signed-in account gets, links to pages to try and to the
  docs, the plugin's source and this site's config file), the live demo as the frame's children,
  and the `wiring` notes and code in a "How it is wired" disclosure that is closed by default.
  Keep the summary short and put explanation in `wiring`; what the plugin's README already says
  belongs behind the docs link. The section's `id` is its anchor (`/showcase#billing`), with
  `#billing-demo` and `#billing-wiring` inside it; other pages and the seed link to these, so
  keep them. `showcase/plugins.ts` lists the seven plugins once, for the overview cards at the top
  of the page, the sticky section bar and the frame. `showcase/audience.ts` says who is looking
  (visitor, member, read-only viewer or admin). The disclosures are `<details>` elements
  (`showcase/Disclosure.tsx`), so they work without JavaScript. The frame shows the plugin's
  installed version next to the package name: `next.config.ts` reads it from the package in `node_modules` when the site
  is built (`scripts/installed-plugins.mjs`) and passes it on as `KILN_PLUGIN_VERSIONS`, so the
  running server, the Docker image included, needs no `node_modules` for it.
- **The site's own version.** The footer (`src/components/layout/SiteFooter.tsx`) shows the
  version of the site, which is the git tag an image is published from; `package.json` stays at
  `0.0.0`. It reaches the page the same way as the plugin versions: `.github/workflows/docker.yml`
  passes the tag to the Dockerfile as the build argument `KILN_VERSION`, `next.config.ts` checks
  it (`scripts/showcase-version.mjs`) and writes it into the bundle, and
  `src/lib/showcaseVersion.ts` reads it. A build without the argument, or with a value that is
  not a version, is `dev`, which the footer shows as "Unreleased build" without a link. The
  value is fixed at build time, so setting `KILN_VERSION` on a running container changes nothing.
- **Tests.** Integration tests use `getTestPayload()`
  and `seed()`. `vitest.setup.ts` points `DATABASE_URL` and `MEDIA_DIR` at a temporary
  directory before a test file is loaded, so a file may import anything at its top, also a
  component that loads the Payload config, and still never opens `./kiln.db`; e2e tests run against the seeded production build (use `tests/helpers/e2e.ts`).
  E2E tests run in parallel and share the seeded accounts: sign in with the helpers (`signIn`,
  `signInToAdmin`, `adminApi`), which reuse one session per account, and never post a seeded
  login yourself, because logins of one account that overlap sign each other out.
  `tests/e2e/login.e2e.spec.ts` covers the login page and is the exception. A second server
  (`scripts/e2e-plain-server.sh`, reached through `plainURL`) runs with `DEMO_LOGIN_PICKER=false`
  and `ADMIN_PASSWORD`
  on its own copy of the database.
  CI must stay green with no secrets.
- **New collections and endpoints.** A collection you add needs a line in `VIEWER_COLLECTIONS`
  (`src/access/viewer.ts`) that says what the read-only viewer reads of it;
  `tests/int/viewer.int.spec.ts` fails until it has one. Use `demo` for anything a visitor's
  actions write to. A custom endpoint is closed for the viewer without a line; list it in
  `VIEWER_ENDPOINTS` only when it reads and the viewer needs it. A server action starts with
  `if (await refuseViewer())`.
- **Generated files.** `src/payload-types.ts` and `src/app/(payload)/admin/importMap.js` will
  conflict between branches. Resolve by taking either side and rerunning `pnpm generate:types`
  and `pnpm generate:importmap`. Resolve `pnpm-lock.yaml` conflicts with `pnpm install`.

## Experiment results

The homepage hero A/B test stores an `experiment-events` document per visitor for the first
exposure and the first click on the hero's button (`recordExperimentEvent` in
`src/lib/experiments.ts`). The admin panel sums these up at `/admin/experiment-results`. The code
is a prototype for an analytics plugin and is laid out so that it can move:
[`analytics-plugin-notes.md`](analytics-plugin-notes.md) has the design.

- `src/analytics/stats.ts` holds the statistics as pure functions: the Wilson interval on a
  conversion rate, Newcombe's interval on the difference between two rates, Katz's interval on
  the relative change, the thresholds below which nothing is compared, and the chi-square check
  of the observed split against the configured weights.
- `src/analytics/types.ts` defines `ExperimentAggregator` and how an exposure, a visitor and a
  conversion are counted. `src/analytics/sqlite.ts` is the SQLite implementation: it groups in
  the database by variant and UTC day and never loads the events. Per day it gives the
  exposures, the new visitors and the conversions, and per experiment the first exposure and
  the last event. The compound index on (`experiment`, `type`, `createdAt`) serves its queries.
- `src/analytics/results.ts` builds two things from the counts, the flag's variants and the
  statistics. `getExperimentOverview` gives every experiment's state, totals and verdict, for
  the list at the top of the page. `getExperimentReport` adds one experiment's numbers per day
  and their running totals (`cumulative`): the rate up to each day with its Wilson interval.
  Adding the days up is the only arithmetic outside the database. The `verdict` of a summary is
  what the page leads with, and a split mismatch comes before any comparison. Without a `range`
  the whole experiment is counted. The days of a report start at the experiment's first
  exposure when the period opens earlier.
- `eventFilterFor` in the same file takes the reader's rule from the read access of the events
  collection: an admin counts every event, the read-only viewer the seeded ones, and anyone else
  is refused. `src/analytics/endpoint.ts` serves the overview and the report as JSON at
  `GET /api/experiment-events/results`.
- `src/analytics/wording.ts` has the sentences: the headline, the range behind it, and the short
  form for the list.
- `src/components/admin/experiments/` is the page, a server component without a charting
  library. `CumulativeChart` draws the rate so far with its band, `LineChart` the new visitors
  per day, `IntervalPlot` the rates with their intervals. Each chart is rendered in a wide and a
  narrow drawing and a container query shows the one that fits (`Responsive` in `chart.tsx`).
  The numbers of both charts are in one table inside a closed `<details>`. Payload serves a
  custom view to anyone, so the component redirects a visitor without a session to the login
  and a member to the "unauthorized" page before it renders. Payload has no
  setting that puts a custom view in a menu group, so `ResultsNavLink` is registered in
  `afterNavLinks` and moves itself next to "Experiment events".
- `src/seed/experimentEvents.ts` generates the events of four experiments with fixed random
  seeds, dated from the seed day: 3,277 events, the oldest 28 days back. `SEEDED_EXPERIMENTS`
  says how each is drawn and which verdict it is meant to show. Only `home-hero` runs on a page.
  The other three flags carry the tag `demo-history`, which the page shows as a label. All of
  them are demo data, so the viewer sees them. The public table on `/showcase` counts visits to
  the site only and leaves them out (`getExperimentResults`).
- `src/app/(payload)/custom.scss` keeps the admin menu's list below the button that opens and
  closes the menu. Payload lets a scrolled list pass under that button, which under the
  read-only banner looked as if the banner covered the menu.

## The read-only viewer

A public demo cannot give out its admin login, so it gives out the `viewer` role
(`viewer@kiln.test`). Everything about it is decided in `src/access/viewer.ts`:

- **No writes.** `closeForViewer` runs on the finished config in `src/payload.config.ts`, after
  the plugins and after Payload has added its own collections and default endpoints. For the
  viewer it answers false to create, update, delete and unlock on every collection and global,
  and to running, queueing and cancelling jobs. Everyone else gets the answer of the access
  function that was there.
- **Endpoints.** Access functions do not reach a custom endpoint that works with the Local API's
  full access (refund a booking, settle a test payment, mark a notification read). So every
  endpoint in the config gets a check in front of its handler, and for the viewer only these pass:
  Payload's read endpoints, signing in and out, and the few listed in `VIEWER_ENDPOINTS`. The rest
  answer 403. This is a list of what is allowed, so an endpoint a plugin adds in a later version
  is closed until someone lists it.
- **Demo data only.** Collections that a visitor's actions write to have a `demoData` checkbox.
  No request and no hook can set it; `markDemoData` writes it straight to the database at the end
  of the seed, for the documents the seed made. The viewer reads those documents and no others
  in such a collection: not in a list, not by id, not populated inside another document, not
  through a join and not by querying on a field. It reads every document of the collections that
  hold no visitor's data (workshops, products, templates, flags, workflows), and nothing of the
  job queue. `VIEWER_COLLECTIONS` has the rule per collection.
- **Server functions.** The admin panel's own server functions go through
  `src/lib/adminServerFunctions.ts`, which lets the viewer render lists and documents and
  refuses the functions that write. It also keeps the viewer from taking a document lock.
- **Server actions.** The storefront's actions write with full access, so each one starts with
  `refuseViewer()` (`src/lib/auth.ts`).
- **What the viewer does write.** Its own rows in `payload-preferences` (the columns, sort order
  and page size of a list). The panel stores them from server code while it renders a list, and
  the list does not render without it.

The run history would be empty for the viewer, because runs made after the seed are not demo
data. The automation seed therefore runs the studio digest once.

## Staff and permissions

@xtr-dev/payload-permissions decides what a user with the role `staff` may do. The site's own
`role` field stays, and still says who is the admin, the viewer or a member.

- **Capabilities** are defined in `src/permissions.ts`, with the roles the seed keeps
  (`STAFF_ROLES`). A workshop is a scope: a session and a booking belong to the scope of their
  workshop, so a grant for one workshop reaches its sessions and bookings.
- **The plugin** is added in `src/plugins/permissions.ts`. The admin passes every check through
  the `superAdmin` option. The same file hides from staff the collections they hold nothing in.
  That is for the menu only: the access functions decide what a request gets.
- **Access.** `Workshops`, `Sessions` and `Bookings` take their access from `perms.crud` and
  `perms.can`, joined with the public rules that were there (published workshops, a member's own
  bookings). Payments and refunds add `payments:read` and `refunds:read` to their read access,
  and the shop's `isAdmin` also accepts `shop:manage`. Everything else keeps the site's own
  `isAdmin` check: media, plans, the globals, mailing, automation, feature flags, the writes of
  billing, and users.
- **Publishing.** `workshops:publish` is a capability the site checks itself, in the `update`
  access and in a `beforeOperation` hook of `Workshops`. Without it only a draft save passes; a
  publish, an unpublish, a bulk update and a version restore are refused. The price, the titles
  and the emails of a booking come from the published workshop (`src/lib/workshopVersion.ts`),
  so a draft changes nothing a visitor pays or reads.
- **The shared instructor account.** It reads the seeded bookings only (`demoData`, see
  `onlyDemoDataForSharedAccounts`), and from the users collection the accounts of the people
  whose bookings it reads. Staff create no booking. It cannot publish, give a role or a grant, or
  change its own name, email or password, so nothing it does reaches the public site or another
  visitor.
- **The viewer** reads the roles and the seeded grants, and the plugin's `/api/permissions/me`.
  A grant shows as "<holder> in <scope>" in the admin panel: permissions 0.2 stores that
  title on every save of the grant.
- **The query guard.** The plugin refuses a query that filters or sorts a collection on a field
  of a related document the user may not read in full. A request with such a `where` answers 400
  where it answered an empty list before. The site's own pages make no such query.
- **Cost.** A visitor who is not signed in pays nothing, and the admin passes before any query.
  For everybody else a request reads the user's grants once (one query on `permission-grants`),
  when Payload authenticates the user, and every check of the request uses that answer. A
  member's list of workshops went from 3 database reads to 4, and their bookings with relations
  from 7 to 8. The instructor's bookings list takes 9 reads: the same 8 and one for the
  bookings behind the read access of users. That access passes the request on to its query,
  so the query shares the grants the request has read. Keep that in any access function that
  queries with the Local API.
- **`req.user`.** Payload's default `auth.depth` stays, so `req.user.membershipPlan` is filled
  in as before. The plugin adds `roles`, `capabilities` and a computed `permissions` field to
  the user. The plugin's DESIGN.md describes two cases in which Payload never answers a read of
  the user. Both need a document that the user relates to and that relates back to the same
  user. A user here relates to a membership plan and to roles, and neither points back. Keep it
  so, or set `maxDepth: 0` on the field that points back.

## Memberships

A studio membership is a monthly subscription of @xtr-dev/payload-subscriptions.

- **Plans and prices.** The plugin's `prices` collection has one price per membership plan
  (`product` is the plan), in cents with VAT included. `src/seed/subscriptions.ts` creates them.
- **Joining.** `joinPlan` (`src/lib/membership.ts`) calls `createSubscription` with the
  checkout provider. The first payment goes through the test provider's page and saves the
  payment method. A member who already has a membership changes plan with
  `changeSubscriptionPlan`: a dearer plan starts at once and charges the difference to the saved
  payment method, a cheaper one starts at the next renewal.
- **Renewals.** The plugin's `subscriptionRenewals` task is scheduled every 15 minutes on the
  `subscriptions` queue, and `jobs.autoRun` runs that queue every minute. The crons start with
  the server (`src/instrumentation.ts`), so renewals run in the deployed app without a visitor.
- **The account page** (`account/sections/Membership.tsx`) shows the plan, the status, the next
  renewal or the last day, and three server actions: cancel at the end of the month, keep a
  cancelled membership, and pay the open invoice of a renewal that failed. Each action checks
  that the subscription is the member's before it calls the plugin.
- **Emails.** An `afterChange` hook on subscriptions sends "membership started", "renewal
  failed" and "cancelled" from the templates of the same names, in the transaction of the write.
  The plugin's own hooks run after the commit and have no hook for "cancel at the end of the
  month", which is no status change, so they are not used. The cancellation email goes out when
  the member cancels and names the last day; when the renewal run ends the membership at that
  day, `emailKindFor` sends nothing more.
- **Late and failed payments.** Since payload-subscriptions 0.3 the plugin refunds a payment
  that succeeds after its subscription was cancelled, and voids the first invoice when the
  first payment fails. Kiln does neither for subscription payments. `upgradeKeptData` voids the
  open first invoices that memberships ended this way before the upgrade left behind
  (`voidAbandonedFirstInvoices`).
- **Wheel time.** Workshops have `includedInMembership`. When a member whose membership is
  `trialing`, `active` or `past_due` books a session of such a workshop, a `beforeChange` hook
  on bookings sets the amount to 0, and `beginBookingCheckout` confirms a booking of 0 without a
  payment. The seat, the reference, the emails and the release of unpaid bookings stay the same
  as for any booking. The seed adds "Open Wheel Time", priced at €25 for everyone else.
- **Seeded states.** Mara is active on Studio Member, with three paid months, one partly
  refunded. Jonas is past due on Open Studio: the seed asks the test provider to decline his
  renewals (`testRenewalOutcome: 'failed'` in the subscription's `metadata`), and paying the
  open invoice from his account removes that. Lotte cancelled Open Studio and it ended.
- **The viewer** reads every price and the seeded subscriptions, and changes nothing.
- **A kept database.** The plugin adds the tables `prices` and `subscriptions`, a few more for
  their arrays and relations, and columns on `payments` and `invoices`. `docker/prepare-data.mjs`
  does not create tables or relationship columns, so a volume kept from before this version
  stops the container until it is reseeded (`ON_SCHEMA_CHANGE=reseed`). A fresh volume is
  copied from the template and needs nothing.

## Frontend

- Server components fetch through `getPayloadClient()` with `overrideAccess: false` (and `user`
  where relevant), so pages obey the same access rules as the REST API.
- `getCurrentUser()` / `requireUser(returnTo)` in `src/lib/auth.ts` read the `payload-token`
  cookie. Login, registration and logout use Payload's REST endpoints from client forms.
- `/login` shows the demo account picker: `src/lib/demoAccounts.ts` takes the accounts and their
  passwords from `SEED_USERS` in `src/seed/data.ts`, and the picker posts them to the same login
  endpoint as the form. There is no separate way to log in as someone. `DEMO_LOGIN_PICKER=false`
  turns the picker off. The admin is in the picker only while its password is the public one:
  `ADMIN_PASSWORD` replaces it at every start (`src/lib/adminPassword.ts`, called from
  `src/seed/onInit.ts` and at the end of the seed).
- Booking: `/workshops/[slug]` → `/book/[sessionId]` → `reserveSeat` server action creates a
  pending booking → `beginBookingCheckout()` → redirect to the payment page.
- Unpaid bookings: a pending booking holds its seat for `UNPAID_BOOKING_MINUTES` (30,
  `src/lib/bookingHold.ts`). The "Release unpaid orders" workflow runs `releaseUnpaidBookings()`
  (`src/lib/unpaidBookings.ts`) every minute: it cancels older pending bookings, gives their
  seats back, cancels their open payments, voids their open invoices and notifies the member.
  Bookings whose payment is `processing` are left alone. The release and the payments hook
  each claim the booking with `claimUpdate` from `@xtr-dev/payload-tx`, so a payment confirmed
  at the moment of release either keeps its seat or is refunded. A payment that
  succeeds for a cancelled booking is refunded by `syncPurchase`.
- Membership: `/membership/join/[plan]` → `joinMembership` → `beginMembershipCheckout()`, which
  starts a subscription (see [Memberships](#memberships)).
- Checkout (billing): `beginBookingCheckout()` creates an open invoice (its lines in the
  `standard` VAT category, with `pricesIncludeTax`, so the plugin works out the 21% VAT in the
  price) and a payment, then redirects to the provider (the test provider by default). The
  provider returns the visitor to `/checkout/return?t={returnToken}`; a payments `afterChange`
  hook marks the booking paid and, on a full refund, refunded.
- Membership payments made before memberships were subscriptions carry `membershipPlan` and
  `metadata.membershipBefore`. The same hook (`syncPurchase` in `src/plugins/billing.ts`) still
  handles a status change of such a payment, and the membership fields on users belong to them.
- Cookies and https: the site sets four cookies, all `HttpOnly` with `SameSite=Lax`. They are
  Payload's login (`payload-token`), the visitor id (`kiln_vid`, from `src/proxy.ts`), the hero
  preview (`src/components/flags/actions.ts`) and the grant for one order page
  (`orderGrantCookie` in `src/lib/orderLinks.ts`). Each takes `Secure` from `servedOverHttps()`
  in `src/lib/siteOrigin.ts`, which goes by the scheme of the configured site address and not
  by the request, because TLS ends at a reverse proxy. On an https address `src/proxy.ts` also
  adds `Strict-Transport-Security` to the pages of the site and of the admin panel. It does so
  when a request comes in, because the Docker image is built before its address is known.
- Every frontend route is dynamic (`force-dynamic` in the layout).
- Jobs: `src/instrumentation.ts` loads Payload with `cron: true` when the server starts, so the
  `jobs.autoRun` crons (mail queues, billing refunds, the automation scheduler) run from boot and
  not from the first visit. `DISABLE_JOBS_AUTORUN=true` turns them off. Payload keeps one
  instance per process and starts the crons on it once, however many pages and routes ask for
  it with `cron: true` afterwards (`tests/int/instrumentation.int.spec.ts`).
- Validation errors: `next build` gives the start-up code, the REST route and the pages each
  their own copy of the `payload` package, and they share the one Payload instance. An error is
  therefore thrown with the class of one copy and turned into a response by another, which does
  not recognise it and, in Payload 3, leaves `name` and `data` out: an admin form then shows a
  toast and marks no field ([payload#18420](https://github.com/payloadcms/payload/issues/18420)).
  `restoreErrorDetails` (`src/plugins/errorDetails.ts`), an `afterError` hook, puts both back.
  `tests/e2e/server.e2e.spec.ts` checks the response and the form on the production build.
  Remove the hook when the installed Payload recognises such errors itself.

## Shop

The shop is @xtr-dev/payload-ecommerce plus `src/lib/shop.ts`, which holds everything the
storefront does. Its server actions (`src/components/shop/actions.ts`) and pages are thin.

- **Flags.** `shop` gates every route under `/shop` and the nav link (404 while off).
  `shop-free-shipping-banner` shows the promo banner on `/shop`.
- **Catalogue.** `/shop` lists products with the plugin's `getProducts` (`getShopProducts`), which
  returns `active` ones only, and `/shop/[slug]` reads a product with `overrideAccess: false`.
  Stock badges come from the plugin's `checkInventory`; a variant (glaze) with its own `inventory`
  is counted on its own.
- **Search.** The search field on `/shop` passes its word to `getProducts({ search })`, which
  looks in the title, the SKU and the description, and in `summary`, the line on a product's
  card, because the plugin option `productSearchFields` names that field (ecommerce 0.9). The
  description is searched through
  `products.descriptionText`, a plain-text copy the plugin writes whenever a product is saved,
  so the seed fills it. Products in a database kept from before ecommerce 0.7 have no copy yet;
  `upgradeKeptData` (`src/lib/keptData.ts`) runs the plugin's `backfillProductDescriptionText`
  from Payload's `onInit` at every start, which writes only the products that lack it.
- **Cart.** The plugin's helpers bypass access control, because a guest cart belongs to nobody the
  API can identify. So the cart is always the one of its owner (`CartOwner`, picked by
  `cartOwnerFor`). For a signed-in member that is the account, so their cart is the same in every
  browser. For a guest it is the cart stored under the visitor's httpOnly `kiln_vid` cookie (set
  by `src/proxy.ts`). No action or page accepts a cart id, and every write passes the owner as the
  plugin's `owner`, so the plugin checks it again.
- **Signing in.** An `afterLogin` hook on users (`src/plugins/ecommerce.ts`) calls
  `mergeGuestCart`. When the member has no cart, the browser's guest cart becomes theirs.
  Otherwise each guest line is added to the member's cart, up to 10 per line, and the guest cart
  is deleted. Lines the shop refuses now are left out. So after signing out the browser has no
  cart left, and the next person on a shared computer does not see it. The read-only viewer is
  skipped.
- **A member's cart never sits on the cookie.** Checkout before carts followed the account wrote
  the member into the browser's cart, so a kept database can have carts that name both.
  `detachAccountCarts` clears the cookie from such carts: at every start (`upgradeKeptData`), on
  sign-in before the merge, and in an `afterLogout` hook. Otherwise the next guest of that
  browser would get the member's cart, and another member signing in there would get it merged
  into theirs. "Reset my assignment" on
  `/showcase` replaces that cookie, so `resetAssignment` (`src/components/flags/actions.ts`)
  moves the cart to the new id first. Product ids from the browser
  are read with the public access rule, quantities are whole numbers from 1 to 10 per line, and
  prices and totals are always worked out on the server. The cart pages are built from the
  plugin's default cart result (`getCartView`): each line's `maxQuantity` is the upper limit of
  its quantity selector and the number in "Only 2 left", capped at 10 with the plugin's
  `maxQuantityCap`. A line whose product was taken off sale keeps the title it was added with, so
  the cart can say what to remove.
- **Glazes.** Whether a line's glaze fits its product is the plugin's decision: it refuses a
  glaze the product does not have (`unknown_variant`) and a line without one for a product that
  has glazes (`variant_required`), and `orderRefusal` words both. A cart stored before ecommerce
  0.7 can still hold a line without a glaze. The plugin returns it with
  `availability: 'variant_required'`, a price of 0 and the product's glazes as `variantChoices`;
  the cart page marks it, blocks checkout and offers the glazes. Picking one calls
  `chooseCartLineVariant`, which adds that glaze in the line's quantity and then removes the
  line.
- **Orders on pages.** `getOrderForVisitor` and `placeOrder` return the plugin's order result
  (`ShopOrder`): `user` and `coupon` are ids and a line's product is its title, slug, SKU and
  pictures, and `couponCode` is the code of the order's coupon, which the order page shows.
- **Totals.** Prices include VAT, so no `calculateTax` hook is set and an order's `tax` is 0; pages
  show "incl. 21% VAT". Shipping is the site's: €6.95, free from €75 (`shippingFor`). A coupon code
  is previewed with the plugin's `validateCoupon` (`quoteCart`) and applied by the plugin when the
  order is created. A refusal carries a `reason` (`expired`, `min_purchase`, `customer_limit`, …),
  which `couponRefusal` turns into the shop's own message. A once-per-customer code needs a
  signed-in member: the plugin refuses it for a guest with `customer_required`.
- **Rejected orders.** The cart and the coupon are checked before checkout, but another order can
  take the last units or the coupon's last use in between. The plugin then rejects the order with
  an error that carries its cause. `placeOrder` reads it with `getOrderRejection(error)` and
  `orderRefusal` words it: which product is short and how many are left, why the code no longer
  applies, that a product was taken off sale or needs a glaze, or that this cart is already being ordered (the
  plugin claims a cart while it makes an order from it, so a double submit creates one order).
  The cart actions word the plugin's refusal of a cart change the same way. Any other error is
  logged and the customer gets a general message.
- **Checkout.** `/shop/checkout` → `placeOrder`: validates the address (and a guest's email), sets
  the cart's `user` to the signed-in member or nobody (a member's cart already names them), and calls `createOrderFromCart`, which
  prices the lines, applies the coupon and takes the stock. `beginOrderCheckout` then creates an
  open invoice and a payment with an `order` relationship and sends the visitor to the provider.
  The invoice lists the order's lines at their normal prices plus shipping; a coupon's discount is
  the invoice's `discountAmount`, so `amount` (subtotal − discount) equals the order's total. A
  member's invoice gets their name and email from billing's `customerInfoExtractor`; a guest's has
  no `customer` and carries the name and email given at checkout. Both get the order's address
  as the invoice's `billingAddress`, which the invoice page in My studio shows under "Billed to".
  A guest's email is checked with Payload's own validator for email fields (`isStorableEmail`),
  so the form refuses exactly the addresses the order's `customerEmail` field would.
- **Payment sync.** The plugin's billing entry (`ecommerceBilling()` in
  `src/plugins/ecommerce.ts`) adds a payments `afterChange` hook that maps the payment to the
  order: succeeded → `processing` / `paid`; failed or cancelled → `cancelled`; fully refunded →
  `refunded`. It also keeps the order's payment ledger: `amountPaid`, `amountRefunded` and
  `amountDue` (`total − amountPaid + amountRefunded`), all in cents. A payment for less than the
  amount due leaves the order `pending` with `paymentStatus: partially_paid`, which the order
  pages show as "Partly paid" (`orderStatusOf`); Kiln's checkout always pays the whole
  `amountDue`, so only an admin can bring an order there. The plugin restocks and gives the
  coupon use back on cancel and refund. Admins refund from the order's sidebar
  (`POST /api/orders/:id/refund`). The "we refunded your payment" email states `amountRefunded`.
- **Tracking.** When staff set an order's `trackingUrl` to a web address, the order page links
  the tracking number to it (`trackingLink`); any other value leaves the number as text. The
  "order shipped" email and notification do the same: `sendOrderShipped` hands the template
  `trackingUrl`, empty unless it is a web address, and `notifyOrderShipped` writes the number as
  a link. The template of a kept database gets the linking line at the next start, when its
  tracking line is still the seeded one (`upgradeKeptData`).
- **Order page.** `/shop/orders/[orderNumber]` is shown to the holder of the order's access token
  (`?t=`, the link in the order emails), to a browser with a grant cookie for that order, to the
  signed-in member who placed the order and to admins. Everyone else gets a 404. Orders are never
  readable by number or id alone, and guest orders not through the API at all.
- **Back from the payment.** The payment's `redirectUrl` is
  `/shop/orders/return?t={returnToken}`: billing's own return token, not the order's access
  token, because the URL is stored on the payment (which admins read) and sent to the provider.
  The route handler behind it finds the payment by that token, sets an order grant cookie and
  redirects to the plain order page. A grant (`src/lib/orderLinks.ts`) is `<expiry>.<HMAC>` over
  the order number, signed with the Payload secret; the cookie is httpOnly, limited to that
  order page's path and valid for an hour. It holds no token, so reading a payment's return
  token never yields the order's access token. `placeOrderAction` sets the same cookie for the
  browser that placed the order. A return link stops granting access a day after the payment
  was started; later, a member signs in and a guest uses the link in their email.
- **Order link token.** The plugin gives every order a random `accessToken` when it is created
  and checks it with `orders.getOrderByToken({ orderNumber, token })`; the site has no token
  scheme of its own. This is how a guest gets back to their order. The plugin hides the field from
  REST, GraphQL and the admin panel for everyone, admins included, and the site keeps it out of
  every other document an admin can read. Nothing accepts a token from the browser except to
  compare it. An order created before the plugin had the field has no token and opens only for
  its member or an admin.
- **Order token and workflows.** A workflow triggered by an order is handed the order as server
  code reads it, and admins read runs and can write workflows. `FIELD_POLICY` in
  `src/plugins/automation.ts` (the automation plugin's `fieldPolicy` option) therefore gives
  `orders` an allowlist: workflows see an order's number, payment status and each line's product
  and quantity. The token, the customer's email address, name and addresses are not on it, so
  they are absent from a run's trigger data, from step inputs and outputs, from the jobs that run
  the steps, and from what conditions and step inputs are evaluated against. The plugin applies
  the rule wherever an order turns up, also populated inside another document (the notification
  "Shop order paid" creates, a payment an admin's workflow reads), so no hook on `workflow-runs`
  is needed to clean up after it. The other collections the seeded workflows read have allowlists
  of the fields those workflows use; credentials elsewhere (a payment's return token, push
  subscription keys, a guest cart's session id) and the copies of customer details on invoices
  and in the mail outbox are denied by name. The policy does not reach data handed to manual,
  webhook and scheduled triggers or the output of custom and HTTP steps; on this site none of
  those carries a document (`tests/int/automation-policy.int.spec.ts` sweeps the runs of every
  trigger type for tokens, customer details and users' email addresses).
- **Email addresses and workflows.** `users` has an empty allowlist, so a workflow gets a user's
  id and nothing else, whether it reads `users` itself or reaches a user through a relationship
  (a booking's member, an invoice's customer). It can still find users with a query, for
  instance on `role`. The two seeded workflows that mail staff, the morning report and the
  studio digest, use a custom step, `EmailAdminsStepTask` in `src/plugins/automation.ts`
  (step type `email-studio-admins`): it takes a subject and a text, looks up the admins'
  addresses on the server (all admins, or the one whose id it is given; an id that is not an
  admin's fails the step) and returns only how many it mailed. A run of either workflow therefore
  stores the message and a recipient count, and the digest's trigger data holds the id of the
  admin who asked, not their address. The built-in send-email step stays available to workflows
  admins build, for addresses they type in themselves; a run stores that step's `to` and the
  mail server's answer, so it is not used for addresses taken from `users`. While mail is
  captured instead of sent, the message and its recipients are in `mail-outbox` like any other
  captured mail; admins read that collection, and the policy denies workflows its recipients and
  bodies.
- **Whose access a workflow has.** The seeded workflows run as `system`, with full access, and
  are locked by the plugin: nobody edits them, their triggers or their steps through the panel or
  the API. A workflow an admin builds runs as its author: its steps act with the access that
  admin has when the run starts, so it cannot read or query an order's token, and it stops
  working where its author stops being allowed (a demoted admin's workflow can no longer write
  the studio log). `runAs.allowSystem` answers false for everyone, so no admin can save a
  full-access workflow.
- **Order email address and user.** `customerEmail` and `user` are set when the order is created
  and cannot be changed afterwards (`writeOnce` in `src/plugins/ecommerce.ts`). Each field's
  `access.update` is false for everyone, so REST, GraphQL, the admin panel and the Local API with
  `overrideAccess: false` save the rest of an update and leave the field as it was, and the
  panel shows it read-only. A field hook refuses a change from server code that uses the Local
  API with full access; giving a guest order a user is a change too. The address decides who
  receives the order link, and the user decides who the demo mailbox shows it to again, so an
  admin can neither redirect a placed order's emails to themselves nor become its member.
- **Order emails.** The link in the confirmation and shipped emails is the only place the token
  leaves the server. Both sends name `orderToken` in `template.sendTimeVariables`, so the mailing
  plugin stores the `emails` document (body, plain-text part and variables) with its own signed
  placeholder there (`?t=~~send-time.orderToken.…~~`) and never with the token. On every
  delivery attempt the plugin asks `resolveSendTimeVariables` for the value
  (`resolveOrderToken` in `src/plugins/mailing.ts`), so a retried email works too; if the order
  cannot be read the attempt fails instead of mailing a dead link. `resolveOrderToken` only
  returns the token when every recipient is the order's `customerEmail`, so an admin cannot get
  it by creating or readdressing an `emails` document or by copying a placeholder into one, and
  `customerEmail` itself is fixed once the order exists. The capturing transport takes the
  token out again before it stores a message in `mail-outbox` and leaves
  `?t=sent-only-to-the-customer` in the link, which is what the Dev outbox and its preview show.
  On `/mailbox` the link is restored only for the signed-in member who placed the order and
  received the message (`getMailboxMessage` in `src/lib/mailbox.ts`); admins see
  `sent-only-to-the-customer` there and through the API. `tests/int/order-token.int.spec.ts` sweeps every collection an
  admin can read for tokens.
- **Tie-ins.** An orders `afterChange` hook sends the `order-confirmation` email when an order
  becomes paid. When it ships, the hook sends the `order-shipped` email (to the order's
  `customerEmail`, so guests get it too) and notifies the member on the `orders` channel. When a
  payment arrives after its order was cancelled, the plugin refunds it and the hook sends the
  `order-refunded` email. Each goes out once per order, so a redelivered webhook sends nothing new.
  Two workflows in `src/seed/automation.ts` use the shop: "Shop order paid" (studio log, low-stock
  warning to the admin) and "Release unpaid orders" (every minute, a custom step that cancels
  orders left unpaid for 30 minutes so their stock goes back on sale, and a second one that does
  the same for workshop bookings and their seats; its `discardRunWhen` keeps the minutes in which
  nothing was released out of the run history).
- **Paying twice.** Every payment the site creates is for an `open` invoice: a shop order and a
  membership attempt get a new invoice, and a booking's retry reuses its invoice only while that
  is open. The billing
  plugin refuses a new payment for a paid, void or uncollectible invoice with a 400. A payment
  that already existed can still succeed late, after its order was cancelled and its invoice
  voided; the billing entry of the ecommerce plugin (`ecommerceBilling()` in
  `src/plugins/ecommerce.ts`) refunds it. The same goes for a membership
  payment that succeeds after it was declined or cancelled: `syncPurchase` refunds it and starts
  no membership, and the return page then says that the payment was refunded.

## Design system

- Tokens live in `src/styles/tokens.css` (Tailwind v4 `@theme`): surfaces `paper`, `bisque`,
  `sand`, `line`; text `ink`, `ink-soft`; brand `clay` (terracotta, primary), `glaze` (celadon,
  secondary), `ochre` (decorative only), `cobalt` (focus); status colours; `rounded-card`,
  `rounded-pill`, `shadow-card`, `shadow-lift`. Contrast ratios are noted in the file.
- Type: Fraunces (display, `font-display`) with Instrument Sans (body, `font-sans`), via next/font.
- Motifs: kiln-door arch image frames (`.arch`), the ochre hand-drawn underline (the `Squiggle`
  component, styled by `.squiggle`), paper grain (`.grain`), wavy footer edge.
- The underline draws itself once per page load, as a CSS animation of the SVG path's
  `stroke-dashoffset`, so it also plays without JavaScript and ends with the whole line. With
  `prefers-reduced-motion: reduce` the line is there from the start. A line below the first
  screen (the homepage's "What our students say") waits for an `IntersectionObserver` in
  `Squiggle` and draws when it scrolls into view.
- Use the components in `src/components/ui` rather than restyling. Every interactive element gets
  the global `:focus-visible` ring; use semantic landmarks (`Card as="section"` with a heading).
