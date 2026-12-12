import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { isRelease, releaseUrl, siteVersion } from '@/lib/showcaseVersion'

import { showcaseVersion } from '../../scripts/showcase-version.mjs'
import { getTestPayload, type TestPayload } from '../helpers/payload'

/**
 * The footer shows the version of the site, which is the git tag a published image was built
 * from. The build receives it in KILN_VERSION (the Dockerfile's build argument, set by
 * .github/workflows/docker.yml) and next.config.ts passes it through
 * scripts/showcase-version.mjs. These tests hold that a build only shows a number it was given
 * as a version. tests/e2e/site.e2e.spec.ts checks the footer of a built site, and
 * scripts/docker-smoke.sh the footer of an image.
 */

let t: TestPayload
let SiteFooter: () => Promise<unknown>

beforeAll(async () => {
  t = await getTestPayload()
  // Imported here and not at the top of the file: the footer imports the Payload config, which
  // reads DATABASE_URL when it is first imported, and getTestPayload() has to set it before that.
  ;({ SiteFooter } = await import('@/components/layout/SiteFooter'))
})

afterAll(async () => {
  await t?.cleanup()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

/**
 * The site footer as HTML. It is a server component that reads the site settings itself; on the
 * empty database of this file they are blank, which leaves the version line as it is.
 */
const footerHtml = async (): Promise<string> =>
  renderToStaticMarkup((await SiteFooter()) as ReactNode)

describe('the version of the site', () => {
  it('is the tag a build was given, without its v', () => {
    expect(showcaseVersion('v0.6.1')).toBe('0.6.1')
    expect(showcaseVersion('0.6.1')).toBe('0.6.1')
    expect(showcaseVersion(' 1.12.0\n')).toBe('1.12.0')
    expect(showcaseVersion('v0.7.0-rc.1')).toBe('0.7.0-rc.1')
  })

  it('is dev for a build without a tag', () => {
    expect(showcaseVersion(undefined)).toBe('dev')
    expect(showcaseVersion('')).toBe('dev')
    expect(showcaseVersion('dev')).toBe('dev')
  })

  it.each([
    'main',
    'pr-12',
    'latest',
    '0.6',
    'v1',
    '1.2.3.4',
    'v0.6.1 ; rm -rf',
    '0.6.1"><script>',
    '0.0.0-',
    'sha-3f2531c',
  ])('is dev for %j, which is not a version', (raw) => {
    expect(showcaseVersion(raw)).toBe('dev')
  })

  it('links a published version to its page on GitHub', () => {
    expect(isRelease('0.6.1')).toBe(true)
    expect(isRelease('dev')).toBe(false)
    expect(releaseUrl('0.6.1')).toBe(
      'https://github.com/xtr-dev/payload-showcase/releases/tag/v0.6.1',
    )
  })

  it('is not taken from package.json, whose version is never raised', async () => {
    const manifest = (await import('../../package.json')).default
    expect(manifest.version).toBe('0.0.0')
    vi.stubEnv('KILN_VERSION', '')
    expect(siteVersion()).toBe('dev')
  })
})

describe('the footer', () => {
  it('shows the version of a tagged build and links it to the release', async () => {
    vi.stubEnv('KILN_VERSION', '0.6.1')
    const html = await footerHtml()
    expect(html).toContain('data-version="0.6.1"')
    expect(html).toContain(
      '<a href="https://github.com/xtr-dev/payload-showcase/releases/tag/v0.6.1"',
    )
    expect(html).toContain('>Version 0.6.1</a>.')
  })

  it.each(['', 'main', 'pr-12'])(
    'says "Unreleased build" and links to no release when the build was given %j',
    async (raw) => {
      vi.stubEnv('KILN_VERSION', raw)
      const html = await footerHtml()
      expect(html).toContain('data-version="dev"')
      expect(html).toContain('Unreleased build.')
      expect(html).not.toContain('releases/tag')
      expect(html).not.toMatch(/Version \d/)
    },
  )
})
