import { addDataAndFileToRequest, type PayloadHandler } from 'payload'

// A cycle with viewer.ts, which is fine: the message is read when a request comes in.
import { VIEWER_READ_ONLY_MESSAGE } from './viewer'

/** The part of the mailing plugin's service that renders a template to HTML, subject and text. */
type TemplateRenderer = {
  renderTemplateDocument: (
    template: Record<string, unknown>,
    variables: Record<string, unknown>,
  ) => Promise<{ html: string; subject: string; text: string }>
}

/** Serialises a value with object keys in a fixed order, so equal documents give equal strings. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b)))
      : inner,
  )

/**
 * Answers the mailing plugin's template preview (`POST /api/mailing/preview-template`) for the
 * read-only viewer.
 *
 * The plugin's own handler asks for update access to the templates, which the viewer does not
 * have, and the preview on a template's page would show "Preview failed (403)". Letting the
 * viewer through to that handler would let any visitor of a public demo have the server render
 * a template of their own making. So this renders a stored template only: the one whose subject
 * and content are the ones in the request, which is what the page of an unchanged template
 * sends. Anything else is refused. The sample variables come from the request; they are values
 * that the stored template prints.
 */
export const viewerTemplatePreview: PayloadHandler = async (req) => {
  await addDataAndFileToRequest(req)
  const body = (req.data ?? {}) as { content?: unknown; subject?: unknown; variables?: unknown }
  const service = (req.payload as unknown as { mailing?: { service?: TemplateRenderer } }).mailing
    ?.service
  if (!service) return Response.json({ error: 'Mailing service not available' }, { status: 503 })

  const { docs } = await req.payload.find({
    collection: 'email-templates',
    depth: 0,
    limit: 100,
    overrideAccess: false,
    req,
  })
  const content = canonical(body.content)
  const stored = docs.find(
    (template) => template.subject === body.subject && canonical(template.content) === content,
  )
  if (!stored) {
    return Response.json(
      { error: `${VIEWER_READ_ONLY_MESSAGE} It previews the saved templates only.` },
      { status: 403 },
    )
  }
  const variables =
    body.variables && typeof body.variables === 'object' && !Array.isArray(body.variables)
      ? (body.variables as Record<string, unknown>)
      : {}
  try {
    return Response.json(
      await service.renderTemplateDocument(stored as unknown as Record<string, unknown>, variables),
    )
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Failed to render preview' },
      { status: 422 },
    )
  }
}
