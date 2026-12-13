/**
 * Builds what a frame that shows an email gets as its document. Three frames use it: the admin
 * panel's preview of a captured email (src/components/admin/EmailPreview.tsx), the demo mailbox
 * (`/mailbox`) and the rendered template on `/showcase`.
 *
 * A stored email holds whatever a visitor typed into a name or a message field, so the preview
 * treats it as hostile. The frame's `sandbox` attribute is what keeps it harmless; the tags added
 * here decide what a click on a link does and what the mail's requests give away.
 */

/**
 * The `sandbox` value of the preview frame.
 *
 * It leaves out `allow-scripts`, so nothing in the mail runs, and `allow-same-origin`, so the
 * mail is a foreign origin to the admin panel and cannot read its cookies or its pages. It also
 * leaves out `allow-forms` and `allow-top-navigation`: a form in the mail submits nothing and no
 * link can replace the admin panel.
 *
 * `allow-popups` lets a link open a new tab. `allow-popups-to-escape-sandbox` makes that tab an
 * ordinary one. Without it the tab inherits the sandbox, and the site's own pages, which most
 * links in these mails lead to, open with their scripts switched off.
 */
export const EMAIL_PREVIEW_SANDBOX = 'allow-popups allow-popups-to-escape-sandbox'

/**
 * Tags placed at the start of the mail's `<head>`:
 *
 * - The policy forbids script a second time. The sandbox already does; the policy also covers
 *   `javascript:` links, which a browser checks against the policy of the page the link is on.
 * - `no-referrer` keeps the admin URL of the document out of the requests for the mail's images
 *   and out of the pages its links open. Remote images do load, as they do in a mail client, so
 *   the server that hosts an image sees that the mail was opened.
 * - `<base target="_blank">` sends every link without a `target` of its own to a new tab.
 */
const HEAD_TAGS =
  `<meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'">` +
  '<meta name="referrer" content="no-referrer">' +
  '<base target="_blank">'

/**
 * The first of these that the mail contains gets the tags right after it, so that they end up in
 * the head and a doctype stays the first thing in the document.
 */
const INSERT_AFTER = [/<head\b[^>]*>/i, /<html\b[^>]*>/i, /<!doctype\b[^>]*>/i]

/**
 * Returns `html` as a document for the `srcDoc` of the preview frame: the mail as stored, with
 * the tags of `HEAD_TAGS` in its head and with `target="_blank" rel="noopener noreferrer"` on
 * every link.
 *
 * The link attributes are written directly after the tag name. An HTML parser keeps the first of
 * two attributes with the same name, so a `target` or `rel` the mail sets itself is ignored. That
 * closes what `<base>` leaves open: a link with `target="_self"` would load its page inside the
 * frame.
 *
 * The mail is not parsed. A `<a` inside a comment or a style sheet gets the attributes too, which
 * changes nothing a reader sees.
 */
export const buildEmailSrcDoc = (html: string): string => {
  const linked = html.replace(
    /<(a|area)(?=[\s/>])/gi,
    '<$1 target="_blank" rel="noopener noreferrer"',
  )
  for (const pattern of INSERT_AFTER) {
    const match = pattern.exec(linked)
    if (match) {
      const end = match.index + match[0].length
      return linked.slice(0, end) + HEAD_TAGS + linked.slice(end)
    }
  }
  return HEAD_TAGS + linked
}
