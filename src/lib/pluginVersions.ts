/**
 * The installed version of each `@xtr-dev/*` plugin, for the /showcase page.
 *
 * next.config.ts reads the versions from the installed packages when the site is built
 * (scripts/installed-plugins.mjs) and Next.js writes them into the server bundle in place of
 * `process.env.KILN_PLUGIN_VERSIONS`. Outside a Next.js build or dev server (the integration
 * tests, `payload run`) the variable is not set and no version is known.
 */
const versions: Record<string, string> = (() => {
  try {
    const parsed: unknown = JSON.parse(process.env.KILN_PLUGIN_VERSIONS || '{}')
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {}
  } catch {
    return {}
  }
})()

/** The installed version of a package, for example `0.14.0`; undefined when it is not known. */
export const pluginVersion = (pkg: string): string | undefined => {
  const version = versions[pkg]
  return typeof version === 'string' && /^\d+\.\d+\.\d+[\w.+-]*$/.test(version)
    ? version
    : undefined
}

/** The page of one version of a package on npm. */
export const npmVersionUrl = (pkg: string, version: string): string =>
  `https://www.npmjs.com/package/${pkg}/v/${version}`
