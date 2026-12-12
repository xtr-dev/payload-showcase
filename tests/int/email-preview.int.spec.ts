import { describe, expect, it } from 'vitest'

import { kilnEmailLayout } from '@/lib/emailLayout'
import { buildEmailSrcDoc, EMAIL_PREVIEW_SANDBOX } from '@/lib/emailPreview'

const BASE = '<base target="_blank">'

describe('the email preview document', () => {
  it('keeps script and the admin origin out of the frame', () => {
    const tokens = EMAIL_PREVIEW_SANDBOX.split(' ')
    expect(tokens).not.toContain('allow-scripts')
    expect(tokens).not.toContain('allow-same-origin')
    expect(tokens).not.toContain('allow-forms')
    expect(tokens.filter((t) => t.startsWith('allow-top-navigation'))).toEqual([])
    expect(tokens).toContain('allow-popups')
  })

  it('puts the base tag, the script policy and the referrer policy first in the head', () => {
    const doc = buildEmailSrcDoc(
      '<!doctype html><html lang="en"><head data-x="1"><title>Hi</title></head><body>Hi</body></html>',
    )
    expect(doc.startsWith('<!doctype html><html lang="en"><head data-x="1"><meta')).toBe(true)
    expect(doc.indexOf(BASE)).toBeLessThan(doc.indexOf('<title>'))
    expect(doc).toContain(`content="script-src 'none'; object-src 'none'"`)
    expect(doc).toContain('<meta name="referrer" content="no-referrer">')
    expect(doc.match(/<base /g)).toHaveLength(1)
  })

  it('adds the tags to a mail without a head, and keeps a doctype in front', () => {
    expect(buildEmailSrcDoc('<p>Hello</p>')).toMatch(/^<meta [^>]+><meta [^>]+><base [^>]+><p>/)
    expect(buildEmailSrcDoc('<html><body>Hello</body></html>')).toMatch(/^<html><meta /)
    expect(buildEmailSrcDoc('<!DOCTYPE html><p>Hello</p>')).toMatch(/^<!DOCTYPE html><meta /)
  })

  it('does not take <header> for the head', () => {
    const doc = buildEmailSrcDoc('<header>Top</header><p>Hello</p>')
    expect(doc).toMatch(/^<meta /)
    expect(doc).toContain('<header>Top</header>')
  })

  it('opens every link in a new tab, whatever target the mail sets', () => {
    const doc = buildEmailSrcDoc(
      '<a href="https://a.test" target="_self" rel="opener">A</a><A\nhref="/b">B</A>' +
        '<map><area href="/c"></map><abbr>not a link</abbr><article>nor this</article>',
    )
    const attributes = 'target="_blank" rel="noopener noreferrer"'
    expect(doc).toContain(`<a ${attributes} href="https://a.test" target="_self" rel="opener">`)
    expect(doc).toContain(`<A ${attributes}\nhref="/b">`)
    expect(doc).toContain(`<area ${attributes} href="/c">`)
    expect(doc).toContain('<abbr>not a link</abbr><article>nor this</article>')
  })

  it('leaves the rest of the mail as stored, a script included', () => {
    const mail = '<p>Hi <script>alert(1)</script> &amp; bye</p>'
    expect(buildEmailSrcDoc(mail).endsWith(mail)).toBe(true)
  })

  it('handles the site’s own layout', () => {
    const doc = buildEmailSrcDoc(kilnEmailLayout.html)
    expect(doc.indexOf(BASE)).toBeGreaterThan(doc.indexOf('<head>'))
    expect(doc.indexOf(BASE)).toBeLessThan(doc.indexOf('<meta charset'))
    expect(doc).not.toMatch(/<a href/)
  })
})
