# payload-showcase

**Kiln & Co.** is a fictional ceramics studio by the sea. It sells seats in pottery workshops,
studio memberships and, in its shop, the pots themselves. Members get an account area. The site is a working demo of the
[xtr-dev](https://github.com/xtr-dev) plugins for [Payload CMS](https://payloadcms.com): each plugin
powers a real feature instead of a toy example.

Stack: Payload 3 · Next.js 16 (App Router) · SQLite · Lexical · Tailwind CSS v4 · Vitest · Playwright.

## Quick start

Requires Node `^22.23.5 || >=24.22.3` (see `.nvmrc`) and pnpm 11.

```sh
pnpm install
cp .env.example .env    # then set PAYLOAD_SECRET
pnpm dev                # http://localhost:3000, admin at /admin
```

On the first `pnpm dev`, the empty SQLite database (`kiln.db`) is seeded automatically. Run
`pnpm seed` at any time to reset it to the demo data. If a schema change makes the dev database
prompt or fail, delete `kiln.db*` (the database and its write-ahead log, `kiln.db-wal` and
`kiln.db-shm`) and run `pnpm seed`.

`.env.example` sets `SQLITE_SYNCHRONOUS=NORMAL`, which is how the demo runs. SQLite then syncs to
disk at checkpoints of its write-ahead log instead of on every write. Writes are much faster on a
slow disk and a crash cannot corrupt the database, but a power cut can lose the last few writes,
such as an order that was just confirmed. Without the variable the site uses `FULL`, which syncs
every write. Use `FULL` for a site with real orders and payments.

## Demo logins

The seed creates four accounts. Their passwords are public, so treat a site that has them as a
demo. `pnpm seed` refuses to run when `NODE_ENV=production`.

| Role   | Name         | Email              | Password      | In the demo data                                                                                           |
| ------ | ------------ | ------------------ | ------------- | ---------------------------------------------------------------------------------------------------------- |
| Member | Mara Visser  | `mara@kiln.test`   | `kiln-member` | An active Studio Member membership, two bookings (one still to pay), unread notifications, the newsletter. |
| Member | Jonas de Wit | `jonas@kiln.test`  | `kiln-member` | One paid booking, after a card payment that was declined. No membership.                                   |
| Viewer | Pim Jansen   | `viewer@kiln.test` | `kiln-viewer` | Read-only access to the admin panel at `/admin`.                                                           |
| Admin  | Ilse Bakker  | `admin@kiln.test`  | `kiln-admin`  | Full access to the admin panel. On a public site, set `ADMIN_PASSWORD` to replace this password.           |

Nobody has to type these. `/login` shows a dropdown of the accounts and a "Sign in as" button,
which logs in through Payload's normal login endpoint with the password above. A member lands in
the account area, or on the page that sent them to `/login`. The viewer and the admin land in
the admin panel. The admin panel's own login screen at `/admin/login` shows the viewer's email
and password above its form, and the admin's while that login is public.

Under the dropdown, "Sign in with another account" opens the email and password form
(`/login?form=manual`) and "create your own" opens `/register`. Registering is part of the demo:
it sends the welcome email, which appears on `/mailbox`.

The members and the viewer are shared by everyone who visits the demo. A visitor signed in as
one of them cannot change its name, email or password or delete it, "forgot password" is refused
for these accounts, and wrong passwords do not lock them. An account a visitor registers is
their own and has none of these limits.

### The viewer

The viewer is the admin login for visitors of a public demo. Signed in as the viewer, you can
open every screen of the admin panel: the workflow builder and the run history, the feature
flags, the email templates and the outbox, payments and invoices, orders and products. A bar at
the top says that the account is read-only.

The viewer cannot:

- create, change, delete, publish, unpublish, duplicate or restore a document, change a global or
  upload a file, through the panel, REST, GraphQL or the Local API with `overrideAccess: false`;
- use an endpoint that does something: refund a booking or an order, pay or refund through the
  test provider, mark a notification read, call the kiln alert webhook, run the job queues,
  request a password reset;
- have the server render an email template of its own. The preview on a template's page shows
  the viewer the saved template with its saved sample variables;
- book, order, join a membership or change a setting on the site itself;
- read what other visitors entered. In the collections that hold personal data (users, bookings,
  orders, carts, payments, invoices, refunds, emails, the outbox, notifications, push and channel
  subscriptions, experiment events, workflow runs) the viewer sees the documents the seed made
  and none that were created afterwards. That holds for lists, single documents, related
  documents shown inside another one, and search. The seeded members are fictional. The viewer
  does not read the job queue at all.

The one thing the viewer stores is its own list settings in the panel (columns, sort order,
page size), which every visitor signed in as the viewer shares.

Because only seeded documents are shown, the viewer's lists do not grow while the demo runs: an
order that a visitor places appears for the admin and not for the viewer.

### Variables

These are read by the running server, so they also work on a built image without a rebuild.

| Variable                        | Effect                                                                                                                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_PASSWORD=<password>`     | On every start the admin gets this password and its open sessions end. The admin is no longer in the dropdown or on `/admin/login`. See [Running a public demo](#running-a-public-demo). |
| `DEMO_LOGIN_PICKER=false`       | `/login` is the email and password form only, and `/admin/login` shows no login. Set this on a site that is not a demo.                                                                  |
| `DEMO_LOGIN_PICKER_ADMIN=false` | Without `ADMIN_PASSWORD`: the dropdown and `/admin/login` leave the admin out. The admin signs in with the form, with the public password.                                               |

The dropdown lists an account only while a user with that email and role exists, so a database
that was never seeded gets the form without setting anything. It cannot tell that a password was
changed. Choosing such an account shows a message that the password was changed on this site,
with a link to the form. The page sends the listed accounts' seeded passwords to the browser.

### Running a public demo

Set `ADMIN_PASSWORD` to a long random value, for example `openssl rand -base64 24`. Without it
the admin's password is the one in the table above, and anyone who signs in with it reads every
visitor's name, email and address and can change or delete everything. The server logs a warning
at every start while that is the case.

With the variable set:

- The server gives the admin that password each time it starts, before it answers a request. A
  reset of the demo data brings the public password back in the database, and the start that
  follows replaces it again.
- `/login` offers the two members and the viewer, and `/admin/login` shows the viewer's login.
  The admin signs in with the email and password form.
- The value is stored as a salted hash, like any Payload password, and is not written to the log.

A database that an earlier version of the site made has no viewer account, and none of its
documents count as demo data. The site runs on it, and the dropdown lists the accounts that
exist. Reset the demo data once to get the viewer: with Docker, start the container once with
`RESEED_ON_START=true`, which deletes the database and the uploads.

Taking the variable away again leaves the admin with the last password it had. To get the public
one back, reset the demo data.

The shop needs no login: guests can check out too. Discount codes to try: `WELCOME10` (10% off),
`FREESHIP` (free shipping) and `STUDIO5` (€5 off from €40, once per signed-in member).

## How each plugin is showcased

| Plugin                                                                               | On the site                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@xtr-dev/payload-billing`](https://github.com/xtr-dev/payload-billing)             | Checkout for workshop bookings, memberships and shop orders (local test provider by default, Stripe/Mollie via env), payments, invoices and refunds.                                                                                                                                                                                                                                                       |
| [`@xtr-dev/payload-mailing`](https://github.com/xtr-dev/payload-mailing)             | Booking and shop order confirmations, a "your order has shipped" email for members and guests, reminder and welcome emails from templates, and a scheduled newsletter. Mail is captured and shown on `/mailbox`. In the admin panel, a captured email in the Dev outbox shows a rendered preview above its HTML source.                                                                                    |
| [`@xtr-dev/payload-notifications`](https://github.com/xtr-dev/payload-notifications) | An in-app inbox in the account area (bookings, shipped orders, studio news), channels members can opt out of and optional web push.                                                                                                                                                                                                                                                                        |
| [`@xtr-dev/payload-feature-flags`](https://github.com/xtr-dev/payload-feature-flags) | An A/B test on the homepage hero, gated gift cards and shop, a promo banner and a rollout of the new booking flow.                                                                                                                                                                                                                                                                                         |
| [`@xtr-dev/payload-automation`](https://github.com/xtr-dev/payload-automation)       | Code-defined workflows: booking paid → studio log + aftercare follow-up, a kiln-alert webhook that pages the technician (with retries) and broadcasts studio news, opening-hours changes, an admin-run digest, a scheduled 07:00 morning report, a low-stock warning when a shop order is paid and a custom step that releases unpaid orders every minute, with a run history that skips the idle minutes. |
| [`@xtr-dev/payload-ecommerce`](https://github.com/xtr-dev/payload-ecommerce)         | The studio shop at `/shop`: products with glazes and stock, categories, a cart for guests and members, discount codes, checkout and orders.                                                                                                                                                                                                                                                                |

The `/showcase` page explains each one.

## Scripts

| Command                                           | What it does                                                                                           |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `pnpm dev` / `pnpm build` / `pnpm start`          | Next.js dev server, production build, production server                                                |
| `pnpm seed`                                       | Reset the database to the demo data                                                                    |
| `pnpm lint` / `pnpm typecheck`                    | ESLint / `tsc --noEmit`                                                                                |
| `pnpm test:int`                                   | Vitest integration tests: boots Payload through the Local API on a temporary SQLite file per test file |
| `pnpm test:e2e`                                   | Playwright against a production build on a freshly seeded database in `.e2e/` (port 3100)              |
| `pnpm test`                                       | Both test suites                                                                                       |
| `pnpm generate:types` / `pnpm generate:importmap` | Regenerate `src/payload-types.ts` / the admin import map                                               |
| `pnpm generate:vapid`                             | Print a VAPID key pair for optional web push (paste into `.env`)                                       |
| `bash scripts/docker-smoke.sh <image>`            | Start the Docker image on a throwaway volume and check that it answers                                 |

The first `pnpm test:e2e` builds the app; set `E2E_SKIP_BUILD=1` to reuse an existing build.
Run `pnpm exec playwright install chromium` once beforehand.

## Run with Docker

The image holds the built site and a copy of the demo data. It contains no secret: pass
`PAYLOAD_SECRET` when you start it, and keep the same value across restarts, or every login and
order link stops working.

```sh
docker build -t kiln-showcase .
docker run -p 3000:3000 -v kiln-data:/data -e PAYLOAD_SECRET=<long random string> kiln-showcase
```

Generate the secret once with `openssl rand -hex 32`. The site is then at http://localhost:3000
with the [demo logins](#demo-logins) above, the admin's included: the container logs a warning
that the admin login is public. On a server that others can reach, also pass the admin's own
password:

```sh
docker run -p 3000:3000 -v kiln-data:/data \
  -e PAYLOAD_SECRET=<long random string> -e ADMIN_PASSWORD=<another one> kiln-showcase
```

The image holds the demo data with the public admin password. `ADMIN_PASSWORD` is applied when
the server starts, after the container has copied or replaced the demo data, so it also holds
after `RESEED_ON_START=true`. See [Running a public demo](#running-a-public-demo).

Everything the site stores is in `/data`, so mount a volume there:

| Path                                             | What                                           | Variable       |
| ------------------------------------------------ | ---------------------------------------------- | -------------- |
| `/data/kiln.db`, `kiln.db-wal` and `kiln.db-shm` | The SQLite database and its write-ahead log    | `DATABASE_URL` |
| `/data/media/`                                   | Uploaded images                                | `MEDIA_DIR`    |
| `/data/before-reseed/`                           | The previous database and media after a reseed | none           |
| `/data/demo-data-dated-from`                     | The moment the demo data is dated from         | none           |

The server runs as uid 1000. A named volume works as it is; a host directory mounted on `/data`
has to be writable by that user.

On the first start the container copies the demo data into the empty volume. Later starts keep
what is there.

The demo data was generated when the image was built, with its workshop sessions 3 to 40 days
after that day. Each time the container copies the demo data, it moves every date in it forward
by the whole days since the build, so the calendar starts on the day of the copy however old the
image is. Session dates in the seeded emails, notifications and invoices move along, and so do
the weekdays: a session that was seeded on a Tuesday is on a Thursday after a shift of nine days.
The log says `demo data dated from <day>`. Two things do not follow. A time of day written in a
seeded email or notification (`at 18:00`) is one hour off when a change of summer or winter time
lies between the build and the copy. And the three membership invoices stay about a month apart
in days, so two of them can fall in the same calendar month.

A database that is kept is never changed this way, so its sessions do pass. After four days the
container warns about that on every start. To reseed, start the container once with
`-e RESEED_ON_START=true` (this deletes the database and the uploads), or remove the volume. A
demo that restarts every week with `RESEED_ON_START=true` always shows a current calendar.

The site has no migrations, so a newer image may expect tables or columns that the database on
the volume lacks. The container compares the two before it starts the server. It adds a new
optional column to an existing table itself, which changes no stored row, and logs that it did.
The server then fills what it needs in such a column when it starts (for example the search
text of products that the shop's search reads).
It does this with every value of `ON_SCHEMA_CHANGE`. That variable decides what happens when
other differences remain, which the container logs one by one:

| Value            | What happens                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| `fail` (default) | The container exits and the data is untouched. Add what the log lists by hand, or pick one of the others. |
| `reseed`         | The old database and media move to `/data/before-reseed/` and the site starts from the demo data.         |
| `ignore`         | The site starts on the database as it is. Pages that use what the log lists as missing answer 500.        |

Use `reseed` for a demo whose data may be thrown away.

The other variables in `.env.example` work the same way in the container. The image is built
without `NEXT_PUBLIC_SERVER_URL` and `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, so both are read when the
container starts and one image serves any host. Without `NEXT_PUBLIC_SERVER_URL` the site uses
relative URLs, and links in emails point to `http://localhost:3000`: set it to the public origin
on a real host. `GET /api/health` answers 200 when the site can query its database; the image's
health check calls it.

`bash scripts/docker-smoke.sh kiln-showcase` starts the image on a throwaway volume and checks
that it answers, and that demo data from a 30 days old build is installed with upcoming sessions.
CI runs it on every pull request.

### Published image

Pushing a version tag publishes `ghcr.io/xtr-dev/payload-showcase` for `linux/amd64`, after the
same smoke test has passed:

```sh
git tag v1.2.3 && git push origin v1.2.3
```

This gives the image the tags `1.2.3`, `1.2` and `latest`. A pre-release tag such as
`v1.2.3-rc.1` publishes `1.2.3-rc.1` only.

A merge to `main` publishes nothing: no workflow creates a tag. After each merged change that a
visitor of the site can see, the repository's owner is asked whether to release it, and on a yes
the tag is pushed by hand: a patch version for a fix or a dependency upgrade, a minor version for
a new demo feature. Changes to tests or documentation alone are not released. The version in
`package.json` stays `0.0.0`; the tag is the version.

Deploy an exact version (`ghcr.io/xtr-dev/payload-showcase:1.2.3`), not `latest` or `1.2`, so
that a restart never changes the site. A newer version can change the database schema, which is
what `ON_SCHEMA_CHANGE` above is for.

## Contributing

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the layout, the design system and the
per-plugin conventions. PR titles follow Conventional Commits.

## License

MIT for the code, see [`LICENSE`](LICENSE).

The photographs in `src/seed/photos/` are excluded from the MIT licence. They come from Unsplash
and are used under the [Unsplash License](https://unsplash.com/license). [`CREDITS.md`](CREDITS.md)
lists every file with its photographer and source. A Docker image built from this repository
contains them too, as part of the demo data.
