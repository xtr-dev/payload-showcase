/**
 * The address the site is reached at, and what follows from its scheme. This module imports
 * nothing, so the Next.js proxy (src/proxy.ts) and the collection configs can use it.
 */

/** What `siteOrigin` returns while neither PAYLOAD_SERVER_URL nor NEXT_PUBLIC_SERVER_URL is set. */
const DEFAULT_ORIGIN = 'http://localhost:3000'

// Read by computed name: Next.js writes `process.env.NEXT_PUBLIC_*` into a build that is made
// with the variable set, and the address must be the one the server is started with.
const env = (name: string): string | undefined => process.env[name]?.trim() || undefined

/**
 * The site's public origin without a trailing slash: PAYLOAD_SERVER_URL, else
 * NEXT_PUBLIC_SERVER_URL, else `http://localhost:3000`.
 */
export const siteOrigin = (): string =>
  (env('PAYLOAD_SERVER_URL') ?? env('NEXT_PUBLIC_SERVER_URL') ?? DEFAULT_ORIGIN).replace(/\/$/, '')

/**
 * Whether visitors reach the site over https, going by the configured address. The request
 * cannot tell: TLS usually ends at a reverse proxy, and the server itself is spoken to over
 * http.
 *
 * Every cookie the site sets takes its `Secure` attribute from this, so a browser never sends
 * the login or the cart's key over plain http on an https site, while `pnpm dev` and the e2e
 * suite on http://localhost keep their cookies.
 */
export const servedOverHttps = (): boolean => siteOrigin().startsWith('https://')

/**
 * The Strict-Transport-Security header for an https site: for one day a browser that has seen
 * it turns a request to `http://` on this host into `https://` before it sends anything.
 *
 * It is short and has neither `includeSubDomains` nor `preload` on purpose. A longer time locks
 * visitors out for as long when the host stops serving https, other subdomains of the host
 * belong to other sites, and a preload entry takes months to remove. A reverse proxy that ends
 * TLS can send a stricter header of its own in place of this one.
 */
export const HSTS_HEADER = 'max-age=86400'
