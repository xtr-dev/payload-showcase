# payload-showcase

**Kiln & Co.** is a fictional ceramics studio by the sea. It sells seats in pottery workshops,
studio memberships and, in its shop, the pots themselves. Members get an account area, which the
site calls My studio. The site is a working demo of the seven [xtr-dev](https://github.com/xtr-dev)
plugins for [Payload CMS](https://payloadcms.com): each plugin powers a real feature instead of a
toy example.

The site gives the studio no postal address, phone number or contact email address, so nobody
writes or travels to a studio that does not exist. The email addresses of the demo accounts and
the sender of the site's mail end in `.test`, a domain that cannot receive mail.

Stack: Payload 3 · Next.js 16 (App Router) · SQLite · Lexical · Tailwind CSS v4 · Vitest · Playwright.

Contents: [Quick start](#quick-start) · [What is in the demo](#what-is-in-the-demo) ·
[Demo logins](#demo-logins) · [Run with Docker](#run-with-docker) ·
[Environment variables](#environment-variables) · [Scripts](#scripts) ·
[Contributing](#contributing) · [License](#license)

## Quick start

Requires Node `^22.23.5 || ^24.22.3 || >=26.13.1` (`.nvmrc` selects Node 24) and pnpm 11.

```sh
pnpm install
cp .env.example .env    # then set PAYLOAD_SECRET
pnpm dev                # http://localhost:3000, admin at /admin
```

On the first `pnpm dev`, the empty SQLite database (`kiln.db`) is seeded automatically with the
demo data. Run `pnpm seed` at any time to reset it to the demo data. If a schema change makes the
dev database prompt or fail, delete `kiln.db*` (the database and its write-ahead log, `kiln.db-wal`
and `kiln.db-shm`) and run `pnpm seed`.

The demo data is dated from the day it is seeded: its workshop sessions start 3 to 40 days after
that day. In a database that you keep, those sessions pass. Run `pnpm seed` again for a calendar
that starts today.

`.env.example` has every variable with a comment, and
[Environment variables](#environment-variables) lists them with their defaults.

## What is in the demo

### Pages

| Page                     | What a visitor finds there                                                                                                                                                                                                         |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                      | The homepage. Its hero comes in two variants, which is an A/B test.                                                                                                                                                                |
| `/workshops`             | The workshops and their sessions. A signed-in member books a seat in a session and pays for it.                                                                                                                                    |
| `/membership`            | The membership plans. A signed-in member joins one and pays for it.                                                                                                                                                                |
| `/shop`                  | The studio shop: products, a search field, categories, a cart and checkout. Guests can order too.                                                                                                                                  |
| `/gift-cards`            | Gift card amounts that cannot be bought. The page is there to show a feature flag: it and its menu link disappear when the flag is off.                                                                                            |
| `/account`               | My studio, for a signed-in member: membership, bookings, shop orders, payments and invoices, the notification inbox and settings.                                                                                                  |
| `/mailbox`               | The demo mailbox: the emails the site would have sent. A member reads the ones addressed to them, an admin all of them. The page exists while mail is captured, which is until `SMTP_HOST` is set.                                 |
| `/showcase`              | An overview card per plugin, then a section per plugin: the installed version, what the site uses the plugin for, a live demo, and the wiring notes behind "How it is wired". `/showcase/automation` has the workflow run history. |
| `/credits`               | The photographers of the photos on the site, the same list as [`CREDITS.md`](CREDITS.md).                                                                                                                                          |
| `/login` and `/register` | Signing in with a [demo login](#demo-logins), and creating an account of your own.                                                                                                                                                 |
| `/admin`                 | The Payload admin panel. Two of the demo logins open it.                                                                                                                                                                           |
| `/api/health`            | Answers 200 when the site can query its database.                                                                                                                                                                                  |

### How each plugin is showcased

The `/showcase` page shows each plugin on the site itself. Each section there links to the
plugin's docs on [plugins.xtr.dev](https://plugins.xtr.dev), its source and the file in this
repository that configures it.

**[`@xtr-dev/payload-billing`](https://github.com/xtr-dev/payload-billing)**

- Checkout for workshop bookings, memberships and shop orders, with payments, invoices and
  refunds. A member finds their payments and invoices in My studio, and downloads an invoice as
  a PDF there.
- Invoices are numbered one after another per calendar year (`INV-2026-0001`). Every price on
  the site includes 21% VAT, which each invoice and its PDF show.
- Payments go through the plugin's test provider, which simulates them: no money moves. With
  `MOLLIE_API_KEY` set, checkout goes through Mollie instead.
- `STRIPE_SECRET_KEY` registers the Stripe provider and its webhook, so Stripe payments that
  reach the webhook are tracked. Checkout does not use Stripe, because the site has no Stripe
  payment form.
- An admin refunds a paid booking with a button in the booking's sidebar in the admin panel.
  The seat goes back to the session.

**[`@xtr-dev/payload-mailing`](https://github.com/xtr-dev/payload-mailing)**

- Emails from templates: a booking confirmation, a class reminder a day before the session, a
  welcome email after registering, a monthly newsletter that is scheduled ahead, and for shop
  orders a confirmation and a "your order has shipped" email, which guests get too.
- Without `SMTP_HOST` no mail is sent. Every message is captured in the Dev outbox, a collection
  in the admin panel, and shown on `/mailbox`. With `SMTP_HOST` the site sends real mail and
  `/mailbox` answers 404.
- In the admin panel, a captured email in the Dev outbox shows a rendered preview above its HTML
  source, at desktop or phone width. A link in that preview, in a message on `/mailbox` or in
  the template on `/showcase` opens in a new tab. An email in the plugin's Emails collection has the plugin's
  own preview.
- Mail is delivered by Payload's job queue, which the server runs on a cron.

**[`@xtr-dev/payload-notifications`](https://github.com/xtr-dev/payload-notifications)**

- A notification inbox in My studio, and a bell in the site's header with the number of unread
  notifications.
- Four channels. Bookings and Orders are always on. A member can switch off Class reminders and
  Studio news in the settings of My studio.
- Optional web push, when the server has VAPID keys (`pnpm generate:vapid`).

**[`@xtr-dev/payload-feature-flags`](https://github.com/xtr-dev/payload-feature-flags)**

- `home-hero` is the A/B test on the homepage hero: 60% of visitors get variant A, 40% variant B.
  Each view and each click on the hero's button is stored as an experiment event.
- The admin panel has an Experiment results page (`/admin/experiment-results`, in the menu under
  Experiments). It lists the experiments with one line each on what their data supports. For the
  selected experiment it leads with that answer in a sentence, then shows each variant's
  conversion rate with its 95% interval, the rate as it developed day by day with its band, the
  totals, and the new visitors per day next to a check of the traffic split. It names no winner.
  When the split does not fit the configured weights it says so first and compares nothing.
- The seed generates history for four experiments, one for each thing the page can say:

  | Experiment               | Seeded history                            | The page says                                               |
  | ------------------------ | ----------------------------------------- | ----------------------------------------------------------- |
  | `home-hero`              | 28 days, 1,763 visitors, 8.6% and 13.8%   | B converts 5.3 points better than A (2.3 to 8.4)            |
  | `booking-button-label`   | 21 days, 675 visitors, 17.4% and 17.9%    | No difference can be shown yet                              |
  | `gift-card-amounts`      | 4 days, 75 visitors                       | Not enough data yet: 36 of 100 visitors                     |
  | `membership-price-table` | 14 days, 385 visitors, stopped 3 days ago | Split mismatch (61% / 39% against 50% / 50%): no comparison |

  Only `home-hero` runs on a page. The other three are flags that no page reads, with generated
  events; their descriptions and the results page say so.

- `gift-cards` and `shop` switch `/gift-cards` and `/shop` on and off, with their menu links.
- `shop-free-shipping-banner` shows a promo banner on `/shop`.
- `new-booking-flow` is a rollout: half of the members get a new booking form. Of the two demo
  members, Mara Visser gets it and Jonas de Wit keeps the old form.
- The flag panel on `/showcase` shows what the server and the plugin's client hooks decided for
  your browser. Its buttons preview the other hero variant and reset your assignment.

**[`@xtr-dev/payload-automation`](https://github.com/xtr-dev/payload-automation)**

Seven workflows, defined in code (`src/seed/automation.ts`). Several of them write to the studio
log, a public timeline on `/showcase`.

1. **Booking confirmed.** When a booking is paid, it checks that the confirmation email and the
   inbox notification went out, sends the member a "what to bring" notification for the workshop
   and writes to the studio log.
2. **Kiln temperature alert.** The kiln alert webhook receives a temperature reading. At 1250 °C
   or more the workflow pages the technician with an HTTP request to the site's mock pager, which
   it retries up to twice, posts a Studio news notification and writes a warning to the studio
   log. `bash scripts/kiln-alert.sh` sends a reading. On a production server the webhook needs
   [`AUTOMATION_WEBHOOK_SECRET`](#environment-variables).
3. **Opening hours changed.** When an admin changes the opening hours in the site settings, it
   writes the new hours to the studio log.
4. **Studio digest.** An admin starts it with a button on `/showcase`. It counts bookings and log
   entries and mails the result to that admin.
5. **Morning kiln-room report.** Every day at 07:00 studio time (Europe/Amsterdam) it mails the
   admins the day's classes and the bookings that are still to pay.
6. **Shop order paid.** Writes the order to the studio log and, when a product in it is down to
   its low-stock threshold, warns the admin in their inbox.
7. **Release unpaid orders.** Every minute a custom step cancels shop orders that were left
   unpaid for 30 minutes, so their stock goes back on sale. A second step does the same for
   workshop bookings, so their seats go back on sale. A run that released nothing is not kept in
   the run history.

The run history is public on `/showcase/automation`, without the data of each run. In the admin
panel an admin sees every run in full and builds workflows of their own.

**[`@xtr-dev/payload-ecommerce`](https://github.com/xtr-dev/payload-ecommerce)**

- The studio shop at `/shop`: products with glazes and stock, categories, a search that looks in
  title, SKU, description and the summary on a product's card, a cart, discount codes, checkout
  and orders.
- The shop needs no login. A guest gets back to their order through the link in the order
  emails; a member also finds it in My studio.
- A guest's cart belongs to the browser. A member's cart belongs to the account, so it is the
  same in every browser they sign in with. When a guest signs in, the cart they had is added to
  their account's cart. After signing out, the browser starts with an empty cart.
- Discount codes to try: `WELCOME10` (10% off), `FREESHIP` (free shipping) and `STUDIO5` (€5 off
  from €40, once per signed-in member).
- An admin refunds an order with a button in the order's sidebar in the admin panel. The stock
  and the use of the discount code go back.

**[`@xtr-dev/payload-permissions`](https://github.com/xtr-dev/payload-permissions)**

- Roles for studio staff. A capability is a name such as `bookings:read`, defined in code
  (`src/permissions.ts`). A role is a document that lists capabilities, and an admin edits it in
  the admin panel under Roles.
- A grant gives a user a role in one workshop. The seed gives the instructor, Noor Hendriks, the
  Instructor role in the two workshops she teaches. In the admin panel she sees the bookings of
  those two workshops and who made them, and no other booking.
- She edits her two workshops and saves her changes as drafts. Publishing needs the capability
  `workshops:publish`, which the Instructor role does not hold, so the public page stays as it
  was. She reads the other workshops as every visitor does.
- The Shop role lets a member of staff run the shop: products, discount codes, orders and
  refunds. No demo account holds it, because its holder reads every visitor's orders.
- The admin passes every check, and members and the viewer are as they were. `/showcase#permissions`
  lists the roles and the grants as the database has them.

## Demo logins

The seed creates five accounts. Their passwords are public, so treat a site that has them as a
demo. `pnpm seed` refuses to run when `NODE_ENV=production`.

| Role   | Name          | Email              | Password          | In the demo data                                                                                                |
| ------ | ------------- | ------------------ | ----------------- | --------------------------------------------------------------------------------------------------------------- |
| Staff  | Noor Hendriks | `noor@kiln.test`   | `kiln-instructor` | The Instructor role in two workshops. Opens the admin panel at `/admin` for those workshops and their bookings. |
| Member | Mara Visser   | `mara@kiln.test`   | `kiln-member`     | An active Studio Member membership, two bookings (one of them unpaid), unread notifications, the newsletter.    |
| Member | Jonas de Wit  | `jonas@kiln.test`  | `kiln-member`     | One paid booking, after a card payment that was declined. An Open Studio membership whose renewal was declined. |
| Member | Lotte Smit    | `lotte@kiln.test`  | `kiln-member`     | An Open Studio membership that was cancelled and has ended.                                                     |
| Viewer | Pim Jansen    | `viewer@kiln.test` | `kiln-viewer`     | Read-only access to the admin panel at `/admin`.                                                                |
| Admin  | Ilse Bakker   | `admin@kiln.test`  | `kiln-admin`      | Full access to the admin panel. [Running a public demo](#running-a-public-demo) replaces this password.         |

Nobody has to type these. `/login` shows the demo account picker: a dropdown of the accounts and
a "Sign in as" button, which logs in through Payload's normal login endpoint with the account's
password from the table. A member then lands in My studio, and the instructor, the viewer and the
admin in the admin panel. A visitor whom another page sent to `/login` goes back to that page instead.

The picker also links to the email and password form ("Sign in with another account",
`/login?form=manual`) and to `/register` ("create your own"). Registering is part of the demo: it
sends the welcome email, which appears on `/mailbox`.

The admin panel's own login screen at `/admin/login` shows the email and password of the viewer
and of the instructor above its form. It shows the admin's too, until one of the
[demo login variables](#demo-login-variables) takes the admin out.

The members, the instructor and the viewer are shared by everyone who visits the demo. Nobody who is signed in as
one of them can change its name, email or password, "forgot password" is refused for these
accounts, and wrong passwords do not lock them. An account a visitor registers is their own and
has none of these three limits. No visitor can delete an account, their own included: only an
admin can.

### The viewer

The viewer is the admin login for visitors of a public demo. Signed in as the viewer, you can
open every screen of the admin panel: the workflow builder and the run history, the feature
flags and the experiment results, the email templates and the Dev outbox, payments and invoices,
orders and products. A bar
at the top says that the account is read-only.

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
  orders, carts, payments, invoices, refunds, emails, the Dev outbox, notifications, push and
  channel subscriptions, experiment events, workflow runs) the viewer sees the documents the seed
  made and none that were created afterwards. That holds for lists, single documents, related
  documents shown inside another one, search, and the totals on the Experiment results page,
  which count the seeded events only. The seeded members are fictional. The viewer
  does not read the job queue at all.

The one thing the viewer stores is its own list settings in the panel (columns, sort order,
page size), which every visitor signed in as the viewer shares.

Because only seeded documents are shown, the viewer's lists do not grow while the demo runs: an
order that a visitor places appears for the admin and not for the viewer.

### Demo login variables

These three decide which logins the site shows. They are read by the running server, so they also
work on a built image without a rebuild.

| Variable                        | Effect                                                                                                                                                                                 |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_PASSWORD=<password>`     | On every start the admin gets this password and its open sessions end. The admin is no longer in the picker or on `/admin/login`. See [Running a public demo](#running-a-public-demo). |
| `DEMO_LOGIN_PICKER=false`       | `/login` is the email and password form only, and `/admin/login` shows no login. Set this on a site that is not a demo.                                                                |
| `DEMO_LOGIN_PICKER_ADMIN=false` | Without `ADMIN_PASSWORD`: the picker and `/admin/login` leave the admin out. The admin signs in with the form, with the public password.                                               |

The picker lists an account only while a user with that email and role exists, so a database that
was never seeded gets the form without setting anything. The picker cannot tell that an account's
password was changed. Choosing an account whose password was changed shows a message that says
so, with a link to the form. The page sends the listed accounts' seeded passwords to the browser.

### Running a public demo

Set `ADMIN_PASSWORD` to a long random value, for example `openssl rand -base64 24`. Without it
the admin's password is `kiln-admin`, the public one from the [demo logins](#demo-logins), and
anyone who signs in with it reads every visitor's name, email and address and can change or
delete everything. The server logs a warning at every start while that is the case. A value that
is `kiln-admin` itself counts as not set.

With the variable set:

- The server gives the admin that password each time it starts, before it answers a request. A
  reset of the demo data brings the public password back in the database, and the start that
  follows replaces it again.
- `/login` offers the two members and the viewer, and `/admin/login` shows the viewer's login.
  The admin signs in with the email and password form.
- The value is stored as a salted hash, like any Payload password, and is not written to the log.

A database that an earlier version of the site made has no viewer account, and none of its
documents count as demo data. The site runs on it, and the picker lists the accounts that exist.
Reset the demo data once to get the viewer: run `pnpm seed`, or with the Docker image start the
container once with `RESEED_ON_START=true`, which deletes the database and the uploads.

Taking the variable away again leaves the admin with the last password it had. To get the public
one back, reset the demo data.

Set `NEXT_PUBLIC_SERVER_URL` to the address visitors use, for example
`https://kiln.example.com`. When that address starts with `https://`:

- Every cookie the site sets is `Secure`, so a browser sends it over https only. That covers
  the login (`payload-token`), the visitor id a guest's cart is stored under (`kiln_vid`), the hero
  preview from `/showcase` and the cookie that opens a guest's order page. All four are `HttpOnly` with
  `SameSite=Lax` whatever the address is.
- The pages of the site and of the admin panel send `Strict-Transport-Security: max-age=86400`.
  For a day after a visit the browser goes to `https://` by itself when it is given an
  `http://` link to the site. The header names no subdomains and asks for no preload list. A
  reverse proxy in front of the site can send a longer one in its place.

The server does not look at the request to decide this, because TLS usually ends at a reverse
proxy and the request reaches the server over http. With an `http://` address, or without the
variable, no cookie is `Secure` and the header is not sent, so `pnpm dev` works on
`http://localhost:3000`. An https address also works on `http://localhost` in Chrome and
Firefox, which accept `Secure` cookies there. On any other http host the browser drops them and
the login does not stick.

## Run with Docker

The image holds the built site and a copy of the demo data. It contains no secret: pass
`PAYLOAD_SECRET` when you start it. Without one the container exits. Keep the same value across
restarts. A new secret signs everyone out, and a browser that just placed or paid an order loses
its access to that order's page. The links in order emails keep working.

```sh
docker build -t kiln-showcase .
docker run -p 3000:3000 -v kiln-data:/data -e PAYLOAD_SECRET=<long random string> kiln-showcase
```

Generate the secret once with `openssl rand -hex 32`. The site is then at http://localhost:3000
with the [demo logins](#demo-logins), the admin's included: the container logs a warning that
the admin login is public. On a server that others can reach, also pass the admin's own
password:

```sh
docker run -p 3000:3000 -v kiln-data:/data \
  -e PAYLOAD_SECRET=<long random string> -e ADMIN_PASSWORD=<another one> kiln-showcase
```

The demo data in the image has the public admin password. `ADMIN_PASSWORD` is applied when the
server starts, after the container has copied or replaced the demo data, so it also holds after
a reset of the demo data. See [Running a public demo](#running-a-public-demo).

The container runs the site as a production server, and every variable under
[Environment variables](#environment-variables) works in it. Three things differ from a local
setup with `.env.example`:

- The image is built without `NEXT_PUBLIC_SERVER_URL` and `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, so both
  are read when the container starts and one image serves any host. Without
  `NEXT_PUBLIC_SERVER_URL` the site uses relative URLs, and links in emails point to
  `http://localhost:3000`: set it to the public origin on a real host. The demo emails in the
  image were written without it. A container that starts with the variable replaces
  `http://localhost:3000` in the stored emails and in the sample variables of the email
  templates with its value, so the mail in the demo mailbox and the reminders that are still
  to be sent link to the site.
- The kiln alert webhook refuses every call until you pass `AUTOMATION_WEBHOOK_SECRET`. Without
  the variable a production server makes up a new secret on every start.
- The image does not set `SQLITE_SYNCHRONOUS`, so SQLite syncs every write to disk. Pass `NORMAL`
  for the faster setting that `.env.example` uses.

`GET /api/health` answers 200 when the site can query its database; the image's health check
calls it.

`bash scripts/docker-smoke.sh kiln-showcase` starts the image on a throwaway volume and checks
that it answers, and that demo data from a 30 days old build is installed with upcoming sessions.
CI runs it on every pull request and on every push to `main`.

### Data volume

Everything the site stores is in `/data`, so mount a volume there:

| Path                                             | What                                        | Variable       |
| ------------------------------------------------ | ------------------------------------------- | -------------- |
| `/data/kiln.db`, `kiln.db-wal` and `kiln.db-shm` | The SQLite database and its write-ahead log | `DATABASE_URL` |
| `/data/media/`                                   | Uploaded images                             | `MEDIA_DIR`    |

The server runs as uid 1000. A named volume works as it is; a host directory mounted on `/data`
has to be writable by that user.

On the first start the container copies the demo data into the empty volume. Later starts keep
what is there.

### Demo dates

The demo data was generated when the image was built, with its workshop sessions 3 to 40 days
after that day. Each time the container copies the demo data, it moves every date in it forward
by the whole days since the build, so the calendar starts on the day of the copy however old the
image is. Session dates in the seeded emails, notifications and invoices move along, and so do
the weekdays: a session that was seeded on a Tuesday is on a Thursday after a shift of nine days.
The log says `demo data dated from <day>`, and the container writes that moment to
`/data/demo-data-dated-from`. Two things do not follow. A time of day written in a seeded email
or notification (`at 18:00`) is one hour off when a change of summer or winter time lies between
the build and the copy. And the three membership invoices stay about a month apart in days, so
two of them can fall in the same calendar month.

Mara's unpaid booking holds its seat for 30 minutes from its creation date. In a copy of the demo
data that date is the build time moved by whole days, so it is usually older than that already,
and the booking is released in the first minute after the container starts. Where the demo data
is seeded when the server starts instead, the booking is released 30 minutes after the seed.

A database that is kept is never changed this way, so its sessions do pass. After four days the
container warns about that on every start. To reset the demo data, start the container once with
`-e RESEED_ON_START=true` (this deletes the database and the uploads), or remove the volume. A
demo that restarts every week with `RESEED_ON_START=true` always shows a current calendar.

### Schema changes

The site has no migrations, so a newer image may expect tables or columns that the database on
the volume lacks. The container compares the two before it starts the server. It adds a new
optional column to an existing table itself, which changes no stored row, and logs that it did.
The server then fills what it needs in such a column when it starts (for example the search
text of products that the shop's search reads).
It also creates a new index that is not unique, which only makes queries faster.
And it drops a table that the newer image no longer uses when the table holds no row, and logs
which. A table that is no longer used and still has rows is kept, and counts as a difference.
A column that the newer image no longer uses is treated the same way: dropped when no row has a
value in it, kept and counted as a difference otherwise. The exception is the `contact` group
that the site settings had until the studio's address and contact email were removed from the
site. Its three columns are dropped with what they hold, and the log names the values.
It does all of this with every value of `ON_SCHEMA_CHANGE`. That variable decides what happens when
other differences remain, which the container logs one by one:

| Value            | What happens                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fail` (default) | The container exits and the data is untouched. Add what the log lists by hand, or pick one of the others.                                                     |
| `reseed`         | The old database and media move to `/data/before-reseed/` and the site starts from the demo data.                                                             |
| `ignore`         | The site starts on the database as it is. Pages that use what the log lists as missing answer 500. A table or column listed as no longer used breaks no page. |

Use `reseed` for a demo whose data may be thrown away. It is the only reset that keeps the old
data: `RESEED_ON_START=true` makes no copy in `/data/before-reseed/`.

### Published image

Pushing a version tag publishes `ghcr.io/xtr-dev/payload-showcase` for `linux/amd64`, after the
smoke test in `scripts/docker-smoke.sh` has passed:

```sh
git tag v1.2.3 && git push origin v1.2.3
```

This gives the image the tags `1.2.3`, `1.2` and `latest`. A pre-release tag such as
`v1.2.3-rc.1` publishes `1.2.3-rc.1` only.

A merge to `main` publishes nothing. The maintainer tags versions by hand: a patch version for a
fix or a dependency upgrade, a minor version for a new demo feature. The version in
`package.json` stays `0.0.0`; the tag is the version.

The site's footer shows that version and links it to its release page on GitHub. The publishing
workflow passes the tag to the build as the build argument `KILN_VERSION`, so the number is fixed
in the image and a deployment sets nothing. Every other build has no tag to show, and its footer
says "Unreleased build": `pnpm dev`, `pnpm build`, and a `docker build` without the argument. To
give a local image a version:

```sh
docker build --build-arg KILN_VERSION=1.2.3 -t kiln-showcase .
```

A value that is not a version (`main`, `pr-12`) also gives "Unreleased build".

Deploy an exact version (`ghcr.io/xtr-dev/payload-showcase:1.2.3`), not `latest` or `1.2`, so
that a restart never changes the site. A newer version can change the database schema, which is
what `ON_SCHEMA_CHANGE` under [Schema changes](#schema-changes) is for.

## Environment variables

Every variable you can set, for `pnpm dev`, `pnpm start` and the Docker image. Only
`PAYLOAD_SECRET` is required. "Unset" in the default column means the variable has no value
until you give it one.

### Site

| Variable                 | Default                                              | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PAYLOAD_SECRET`         | Unset, required                                      | Signs logins and the access a browser gets to an order it placed. The Docker container exits without it, and with the placeholder from `.env.example`.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `DATABASE_URL`           | `file:./kiln.db`, in the image `file:/data/kiln.db`  | The SQLite file.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `SQLITE_SYNCHRONOUS`     | `FULL`; `.env.example` sets `NORMAL`                 | `FULL` syncs every write to disk. `NORMAL` syncs at checkpoints of the write-ahead log: faster on a slow disk and a crash cannot corrupt the database, but a power cut can lose the last few writes, such as an order that was just confirmed. Use `FULL` for a site with real orders and payments.                                                                                                                                                                                                                                                             |
| `NEXT_PUBLIC_SERVER_URL` | Unset; `.env.example` sets `http://localhost:3000`   | The public origin of the site. Without it the site uses relative URLs and links in emails point to `http://localhost:3000`. `pnpm build` fixes the value into the build when it is set then; the Docker image is built without it and reads it at every start. A server that starts with a value other than `http://localhost:3000` replaces that address in the emails and email templates it has stored. An `https://` value makes the cookies `Secure` and adds the `Strict-Transport-Security` header: see [Running a public demo](#running-a-public-demo). |
| `PAYLOAD_SERVER_URL`     | The value of `NEXT_PUBLIC_SERVER_URL`                | The origin a payment provider sends the visitor back to. Read at every start, so it can differ from the value in a build. When it is set, its scheme decides whether cookies are `Secure`.                                                                                                                                                                                                                                                                                                                                                                      |
| `MEDIA_DIR`              | `./media`, in the image `/data/media`                | Where uploaded images are stored.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `SEED_ON_INIT`           | `true`                                               | `false` stops `pnpm dev` from seeding an empty database. A production server never seeds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `KILN_VERSION`           | Unset; the published image is built with its git tag | The version in the site's footer, for example `0.6.1`. Read by `pnpm build`, `pnpm dev` and `docker build` (as a build argument), never by a running server or container. Unset, or not a version, gives "Unreleased build". See [Published image](#published-image).                                                                                                                                                                                                                                                                                           |

### Logins

| Variable                  | Default | Effect                                                                                                        |
| ------------------------- | ------- | ------------------------------------------------------------------------------------------------------------- |
| `ADMIN_PASSWORD`          | Unset   | The admin's own password, which replaces the public one. See [Running a public demo](#running-a-public-demo). |
| `DEMO_LOGIN_PICKER`       | `true`  | `false` turns the demo account picker off. See [Demo login variables](#demo-login-variables).                 |
| `DEMO_LOGIN_PICKER_ADMIN` | `true`  | `false` leaves the admin out of the picker while `ADMIN_PASSWORD` is not set.                                 |

### Docker image

The container's start script reads these two; they do nothing outside the image.

| Variable           | Default | Effect                                                                                                                                               |
| ------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RESEED_ON_START`  | Unset   | `true` replaces the database and the uploads with the demo data on every start, dated from that day. See [Demo dates](#demo-dates).                  |
| `ON_SCHEMA_CHANGE` | `fail`  | What the container does when the database on the volume does not fit the image: `fail`, `reseed` or `ignore`. See [Schema changes](#schema-changes). |

### Billing

| Variable                | Default | Effect                                                                                                                                           |
| ----------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `MOLLIE_API_KEY`        | Unset   | Checkout goes through Mollie instead of the test provider. Mollie posts to `<server URL>/api/payload-billing/mollie/webhook`, which needs HTTPS. |
| `STRIPE_SECRET_KEY`     | Unset   | Registers the Stripe provider and its webhook at `/api/payload-billing/stripe/webhook`. Checkout does not use Stripe.                            |
| `STRIPE_WEBHOOK_SECRET` | Unset   | The signing secret of that Stripe webhook.                                                                                                       |

### Mailing

| Variable               | Default                        | Effect                                                                                                                            |
| ---------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `SMTP_HOST`            | Unset                          | Sends real mail through this server. Without it mail is captured in the Dev outbox and shown on `/mailbox`.                       |
| `SMTP_PORT`            | `587`                          | Port 465 uses implicit TLS, other ports STARTTLS.                                                                                 |
| `SMTP_USER`            | Unset                          | The SMTP user name. Without it the site connects without signing in.                                                              |
| `SMTP_PASS`            | Unset                          | The SMTP password.                                                                                                                |
| `MAIL_FROM`            | `Kiln & Co. <hello@kiln.test>` | The sender of every email.                                                                                                        |
| `DISABLE_JOBS_AUTORUN` | `false`                        | `true` stops the cron that runs the job queues, so no mail is delivered, no refund is processed and no scheduled workflow starts. |

### Notifications

| Variable                       | Default                  | Effect                                                                                                 |
| ------------------------------ | ------------------------ | ------------------------------------------------------------------------------------------------------ |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | Unset                    | With `VAPID_PRIVATE_KEY`, turns on web push. `pnpm generate:vapid` prints a pair. Read at every start. |
| `VAPID_PRIVATE_KEY`            | Unset                    | The private half of the pair.                                                                          |
| `VAPID_SUBJECT`                | `mailto:hello@kiln.test` | The contact address that push services get.                                                            |

### Automation

| Variable                       | Default                                                                           | Effect                                                                                                                                                                                    |
| ------------------------------ | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUTOMATION_WEBHOOK_SECRET`    | In development a public default; in production a new random secret on every start | The secret a caller of the kiln alert webhook sends. A production server (`pnpm start`, the Docker image) without the variable refuses every call. After changing it, restart the server. |
| `PUBLIC_KILN_PAGER_URL`        | This site's mock pager                                                            | Where the kiln alert workflow's HTTP request goes.                                                                                                                                        |
| `PAYLOAD_AUTOMATION_LOG_LEVEL` | `warn`                                                                            | `info` adds a log line per started workflow and finished step, `debug` more.                                                                                                              |

## Scripts

| Command                                               | What it does                                                                                                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev` / `pnpm build` / `pnpm start`              | Next.js dev server, production build, production server                                                                                                             |
| `pnpm devsafe`                                        | Deletes `.next`, then starts the dev server                                                                                                                         |
| `pnpm seed`                                           | Reset the database to the demo data                                                                                                                                 |
| `pnpm lint` / `pnpm typecheck` / `pnpm format`        | ESLint / `tsc --noEmit` / Prettier, which rewrites the files                                                                                                        |
| `pnpm test:int`                                       | Vitest integration tests: boots Payload through the Local API on a temporary SQLite file per test file                                                              |
| `pnpm test:e2e`                                       | Playwright against a production build on a freshly seeded database in `.e2e/` (port 3100)                                                                           |
| `pnpm test`                                           | Both test suites                                                                                                                                                    |
| `pnpm e2e:server`                                     | Starts the server that `pnpm test:e2e` tests, without running the tests                                                                                             |
| `pnpm generate:types` / `pnpm generate:importmap`     | Regenerate `src/payload-types.ts` / the admin import map                                                                                                            |
| `pnpm generate:vapid`                                 | Print a VAPID key pair for optional web push (paste into `.env`)                                                                                                    |
| `pnpm payload <command>`                              | The Payload CLI                                                                                                                                                     |
| `bash scripts/kiln-alert.sh [temperature] [site URL]` | Post a reading to the kiln alert webhook. Defaults: 1290 °C, `http://localhost:3000`                                                                                |
| `node scripts/generate-icons.mjs`                     | Render `favicon.ico` and `apple-icon.png` from `src/app/icon.svg`                                                                                                   |
| `bash scripts/docker-smoke.sh <image> [host port]`    | Start the Docker image on a throwaway volume and check that it answers. Default port: 3000. Set `EXPECT_VERSION=1.2.3` for an image built with `KILN_VERSION=1.2.3` |

Run `pnpm exec playwright install chromium` once before the first `pnpm test:e2e`. Every
`pnpm test:e2e` builds the app; set `E2E_SKIP_BUILD=1` to reuse the build that is in `.next`. The
suite starts a second server on port 3101, with the demo account picker off and an
`ADMIN_PASSWORD`. `E2E_PORT` and `E2E_PLAIN_PORT` change the two ports.

## Contributing

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the layout, the design system and the
per-plugin conventions. PR titles follow Conventional Commits.

## License

MIT for the code, see [`LICENSE`](LICENSE).

The photographs in `src/seed/photos/` are excluded from the MIT licence. They come from Unsplash
and are used under the [Unsplash License](https://unsplash.com/license). [`CREDITS.md`](CREDITS.md)
lists every file with its photographer and source, and the site shows the same list on
`/credits`. A Docker image built from this repository contains the photographs too, as part of
the demo data.
