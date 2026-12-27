import fs from 'fs'
import path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { installedPluginVersions } from '../../scripts/installed-plugins.mjs'

/**
 * The plugin versions /showcase shows come from scripts/installed-plugins.mjs through
 * next.config.ts. These tests hold that list against the lockfile, so the number on the page is
 * the version that is installed. tests/e2e/site.e2e.spec.ts checks the rendered page.
 */

const PLUGINS = [
  'automation',
  'billing',
  'ecommerce',
  'feature-flags',
  'mailing',
  'notifications',
  'permissions',
  'subscriptions',
]

/** The version pnpm-lock.yaml resolved for a direct dependency of the site. */
const lockedVersion = (name: string): string => {
  const lock = fs.readFileSync(path.resolve('pnpm-lock.yaml'), 'utf8')
  const entry = new RegExp(
    `\\n      '${name}':\\n        specifier: [^\\n]+\\n        version: ([^\\n(]+)`,
  )
  return entry.exec(lock)?.[1] ?? `no entry for ${name}`
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('the plugin versions on /showcase', () => {
  it('are the installed ones: every @xtr-dev plugin, at the version in the lockfile', () => {
    const versions = installedPluginVersions(process.cwd())
    // payload-tx is a library the site uses directly (src/lib/unpaidBookings.ts), not a plugin
    // with a section of its own; its version is listed all the same.
    expect(Object.keys(versions)).toEqual(
      [...PLUGINS, 'tx'].map((name) => `@xtr-dev/payload-${name}`),
    )
    for (const [name, version] of Object.entries(versions)) {
      expect(version, name).toMatch(/^\d+\.\d+\.\d+/)
      expect(version, name).toBe(lockedVersion(name))
    }
  })

  it('reach the page through the variable next.config.ts sets, and are left out when it is unusable', async () => {
    vi.stubEnv(
      'KILN_PLUGIN_VERSIONS',
      JSON.stringify({ '@xtr-dev/payload-billing': '0.14.0', '@xtr-dev/payload-tx': '<b>' }),
    )
    const { npmVersionUrl, pluginVersion } = await import('@/lib/pluginVersions')
    expect(pluginVersion('@xtr-dev/payload-billing')).toBe('0.14.0')
    expect(pluginVersion('@xtr-dev/payload-tx')).toBeUndefined()
    expect(pluginVersion('@xtr-dev/payload-mailing')).toBeUndefined()
    expect(npmVersionUrl('@xtr-dev/payload-billing', '0.14.0')).toBe(
      'https://www.npmjs.com/package/@xtr-dev/payload-billing/v/0.14.0',
    )

    vi.resetModules()
    vi.stubEnv('KILN_PLUGIN_VERSIONS', 'not json')
    const broken = await import('@/lib/pluginVersions')
    expect(broken.pluginVersion('@xtr-dev/payload-billing')).toBeUndefined()
  })
})
