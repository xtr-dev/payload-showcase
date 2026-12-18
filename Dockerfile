# syntax=docker/dockerfile:1

# Kiln & Co. demo site: Payload + Next.js on SQLite.
#
# The image is built without PAYLOAD_SECRET and without NEXT_PUBLIC_SERVER_URL, so one image runs
# on any host: both are read from the container's environment when it starts.
#
# Every stage uses the same Debian (glibc) base. The SQLite driver (libsql) and sharp install a
# prebuilt binary for the libc they are installed on, so the runtime stage must not switch to
# Alpine (musl) while the dependencies are installed on Debian.
ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

# --- Dependencies ------------------------------------------------------------------------------
FROM base AS deps
# corepack installs the pnpm version named in package.json's `packageManager` on first use.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir /pnpm-store

# --- Build -------------------------------------------------------------------------------------
FROM deps AS build
COPY . .

# The demo database. The repo has no migrations: Payload only creates tables in development
# mode, and `next start` on an empty database has none. So the seed runs here, in development
# mode, and the runtime stage ships its result (/seed/kiln.db and /seed/media) as a template that
# docker/prepare-data.mjs copies to the data volume when the volume has no database yet. The seed
# dates the data from the day of this build; the copy moves those dates to the day it is made.
#
# PAYLOAD_SECRET here only lets Payload start for the seed. Nothing in the seeded database is
# derived from it (passwords are salted hashes), and the running container requires its own.
#
# PAYLOAD_TX_SILENCE_NO_TRANSACTIONS_WARNING silences payload-tx's warning that writes spanning
# several documents are not atomic on SQLite. The seed runs once, in a single process, on a fresh
# database, and a failed seed fails the build, so no half-written data can ship. The variable is set
# on this command only and not with ENV, so the running container still prints the warning.
RUN mkdir /seed \
    && NODE_ENV=development \
       PAYLOAD_SECRET=image-build-seed-only \
       PAYLOAD_TX_SILENCE_NO_TRANSACTIONS_WARNING=true \
       DATABASE_URL=file:/seed/kiln.db \
       MEDIA_DIR=/seed/media \
       pnpm seed \
    && node --disable-warning=ExperimentalWarning docker/seal-seed.mjs /seed

# NEXT_OUTPUT=standalone makes next.config.ts emit .next/standalone: server.js plus only the
# node_modules files the server loads. The build needs no secret and no database, because every
# route is rendered on request.
#
# The build copies every file under src/ that server code can reach into the standalone output,
# and that includes the seed's photo files (src/seed/photos). The running server never seeds, and
# the same photos are already in /seed/media, so the second copy is removed.
#
# KILN_VERSION is the version the footer shows, for example 0.6.1. The workflow that publishes the
# image passes the git tag; without the argument the footer says "Unreleased build". It is
# declared here and not at the top of the stage, so that a new version does not run the seed again.
#
# The standalone output has pdfmake, which renders invoice PDFs, because src/payload.config.ts
# imports the billing plugin's pdfmake entry and next.config.ts adds pdfmake's fonts.
ARG KILN_VERSION=
RUN KILN_VERSION="$KILN_VERSION" NEXT_OUTPUT=standalone pnpm build \
    && rm -rf .next/standalone/src/seed/photos

# --- Runtime -----------------------------------------------------------------------------------
FROM base AS runtime
ENV NODE_ENV=production \
    NODE_OPTIONS=--no-deprecation \
    PORT=3000 \
    # Docker sets HOSTNAME to the container id, and the standalone server listens on HOSTNAME.
    HOSTNAME=0.0.0.0 \
    # All state lives in /data: the database with its write-ahead log files, and uploads.
    DATABASE_URL=file:/data/kiln.db \
    MEDIA_DIR=/data/media

COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /seed ./seed
COPY docker/entrypoint.sh docker/prepare-data.mjs docker/shift-dates.mjs ./docker/

# The server runs as the unprivileged `node` user (uid 1000) and writes to two places only: the
# data directory and Next.js' image cache.
RUN mkdir -p /data /app/.next/cache && chown node:node /data /app/.next/cache
USER node
VOLUME /data
EXPOSE 3000

# /api/health answers 200 only when the server can query the database.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

ENTRYPOINT ["/app/docker/entrypoint.sh"]
CMD ["node", "server.js"]
