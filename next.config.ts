import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'
import path from 'path'
import { fileURLToPath } from 'url'

import { installedPluginVersions } from './scripts/installed-plugins.mjs'

const __filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(__filename)

const nextConfig: NextConfig = {
  // The Docker image builds with NEXT_OUTPUT=standalone, which writes a self-contained server to
  // .next/standalone. It is opt-in because `next start` (pnpm start, the e2e server) does not
  // serve a standalone build.
  output: process.env.NEXT_OUTPUT === 'standalone' ? 'standalone' : undefined,
  // The installed version of each @xtr-dev plugin, read here once and written into the bundle,
  // so /showcase can show it without reading node_modules at run time (src/lib/pluginVersions.ts).
  env: {
    KILN_PLUGIN_VERSIONS: JSON.stringify(installedPluginVersions(dirname)),
  },
  images: {
    localPatterns: [
      {
        pathname: '/api/media/file/**',
      },
    ],
  },
  webpack: (webpackConfig) => {
    webpackConfig.resolve.extensionAlias = {
      '.cjs': ['.cts', '.cjs'],
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
      '.mjs': ['.mts', '.mjs'],
    }

    return webpackConfig
  },
  turbopack: {
    root: path.resolve(dirname),
  },
}

export default withPayload(nextConfig, { devBundleServerPackages: false })
