/** What a build without a version tag is called: every build but the one docker.yml publishes. */
export const UNRELEASED = 'dev'

/**
 * The version of the site itself, from the value a build was given in `KILN_VERSION`.
 *
 * The version of the site is its git tag, and `package.json` does not carry it (it stays
 * `0.0.0`). Only the build of a published image knows the tag: .github/workflows/docker.yml
 * passes it to the Dockerfile as the build argument `KILN_VERSION`. next.config.ts calls this
 * when the site is built or the dev server starts and writes the result into the bundle (see
 * src/lib/showcaseVersion.ts).
 *
 * @param {string | undefined} raw A version with or without the tag's `v`: `v0.6.1`, `0.6.1` or
 *   the pre-release `0.7.0-rc.1`.
 * @returns {string} The version without the `v`, for example `0.6.1`. `dev` when `raw` is
 *   missing, empty or anything that is not a version, such as the branch name `main` or the
 *   `pr-12` that Docker's metadata action makes up for a pull request, so that a build never
 *   shows a release number it was not built from.
 */
export const showcaseVersion = (raw) => {
  const match = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)$/.exec((raw ?? '').trim())
  return match ? match[1] : UNRELEASED
}
