import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'
import { realpathSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

import { installedPluginVersions } from './scripts/installed-plugins.mjs'
import { showcaseVersion } from './scripts/showcase-version.mjs'

const __filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(__filename)

// The directory pdfmake is really in, relative to this project. With pnpm, node_modules/pdfmake
// is a link to node_modules/.pnpm/pdfmake@<version>/node_modules/pdfmake.
const pdfmakeDirectory = path.relative(
  dirname,
  realpathSync(path.join(dirname, 'node_modules/pdfmake')),
)

const nextConfig: NextConfig = {
  // The Docker image builds with NEXT_OUTPUT=standalone, which writes a self-contained server to
  // .next/standalone. It is opt-in because `next start` (pnpm start, the e2e server) does not
  // serve a standalone build.
  output: process.env.NEXT_OUTPUT === 'standalone' ? 'standalone' : undefined,
  // Invoice PDFs in the standalone output. The billing plugin's pdfmake entry, imported in
  // src/payload.config.ts, lets the tracing find pdfmake and the packages it depends on. pdfmake
  // stays out of the server bundle: compiled into it, it looks for its fonts in a directory that
  // does not exist. The tracing does not find the Roboto font files, which pdfmake only names by
  // their path, so they are added here, from pdfmake's real directory: a pattern through pnpm's
  // link would replace the link with a directory that holds only the fonts.
  serverExternalPackages: ['pdfmake'],
  outputFileTracingIncludes: {
    '/*': [path.join(pdfmakeDirectory, 'fonts/Roboto/*.ttf')],
  },
  // The installed version of each @xtr-dev plugin, read here once and written into the bundle,
  // so /showcase can show it without reading node_modules at run time (src/lib/pluginVersions.ts).
  env: {
    KILN_PLUGIN_VERSIONS: JSON.stringify(installedPluginVersions(dirname)),
    // The site's own version for the footer: the git tag an image is published from, which only
    // the build knows (the Dockerfile's build argument KILN_VERSION). Anything else becomes `dev`.
    KILN_VERSION: showcaseVersion(process.env.KILN_VERSION),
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
