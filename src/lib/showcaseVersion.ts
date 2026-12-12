import { showcaseVersion, UNRELEASED } from '../../scripts/showcase-version.mjs'

/**
 * The version of the site this server was built from, for the footer: `0.6.1` in an image that
 * was published from the tag `v0.6.1`, and `dev` in every other build (`pnpm dev`, `pnpm build`,
 * a `docker build` without the build argument `KILN_VERSION`).
 *
 * It is fixed when the site is built: next.config.ts writes the checked value into the server
 * bundle in place of `process.env.KILN_VERSION`, so setting the variable on a running server or
 * container changes nothing. The value is checked here again because outside a Next.js build
 * (the integration tests, `payload run`) the variable is read as it is.
 */
export const siteVersion = (): string => showcaseVersion(process.env.KILN_VERSION)

/** Reports whether a value of {@link siteVersion} is a published version and not `dev`. */
export const isRelease = (version: string): boolean => version !== UNRELEASED

/** The page of a published version on GitHub: its release when there is one, else its tag. */
export const releaseUrl = (version: string): string =>
  `https://github.com/xtr-dev/payload-showcase/releases/tag/v${version}`
