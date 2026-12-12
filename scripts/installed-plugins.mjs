import fs from 'node:fs'
import path from 'node:path'

/**
 * The version of every `@xtr-dev/*` package the site depends on directly, as installed: read
 * from each package's own `package.json` in `node_modules`, not from the range in the site's
 * `package.json` (`^0.7.0` also allows 0.7.3).
 *
 * next.config.ts calls this when the site is built or the dev server starts and hands the
 * result to the pages as `process.env.KILN_PLUGIN_VERSIONS` (see src/lib/pluginVersions.ts). The
 * running server never reads `node_modules` for it, which the Docker image's standalone output
 * only holds in part.
 *
 * @param {string} root Directory that holds the site's package.json and node_modules.
 * @returns {Record<string, string>} Package name to version, for example
 *   `{ '@xtr-dev/payload-billing': '0.14.0' }`. A package that is not installed is left out.
 */
export const installedPluginVersions = (root) => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const versions = {}
  for (const name of Object.keys(manifest.dependencies ?? {}).sort()) {
    if (!name.startsWith('@xtr-dev/')) continue
    try {
      const installed = JSON.parse(
        fs.readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8'),
      )
      if (typeof installed.version === 'string') versions[name] = installed.version
    } catch {
      // Not installed: the page shows the plugin without a version.
    }
  }
  return versions
}
