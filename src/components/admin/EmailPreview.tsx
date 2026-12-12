'use client'

import { useFormFields } from '@payloadcms/ui'
import { useMemo, useState } from 'react'

import { buildEmailSrcDoc, EMAIL_PREVIEW_SANDBOX } from '@/lib/emailPreview'

/** Widths of the mail inside the frame area, in pixels. The templates are 600 wide plus padding. */
const WIDTHS = { desktop: 700, phone: 375 } as const

type Width = keyof typeof WIDTHS

/**
 * The rendered email on a document that stores one in an `html` and a `text` field. It is the
 * `ui` field above the Html field of the dev outbox (src/plugins/mailing.ts).
 *
 * The component reads both fields from the form the document view has already loaded. It calls
 * no endpoint, so whoever may open the document sees the preview, and nobody else does.
 *
 * The mail is shown in a sandboxed frame, where its scripts and forms do nothing and its links
 * open in a new tab (see src/lib/emailPreview.ts for the reasons). A mail without HTML shows its
 * plain-text body instead.
 *
 * The frame cannot report how tall the mail is, because that would take a script inside it. It
 * starts at a fixed height and the reader drags its lower edge to resize it.
 */
export const EmailPreview = () => {
  const html = useFormFields(([fields]) => fields.html?.value)
  const text = useFormFields(([fields]) => fields.text?.value)
  const [width, setWidth] = useState<Width>('desktop')

  const hasHtml = typeof html === 'string' && html.trim() !== ''
  const hasText = typeof text === 'string' && text.trim() !== ''
  const srcDoc = useMemo(() => (hasHtml ? buildEmailSrcDoc(html) : ''), [hasHtml, html])

  return (
    <div className="field-type" data-testid="email-preview" style={{ marginBottom: 'var(--base)' }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.5rem',
          marginBottom: '0.5rem',
        }}
      >
        <span className="field-label" style={{ padding: 0 }}>
          Preview
        </span>
        {hasHtml && (
          <div role="group" aria-label="Preview width" style={{ display: 'flex', gap: '0.25rem' }}>
            {(Object.keys(WIDTHS) as Width[]).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={width === option}
                onClick={() => setWidth(option)}
                style={{
                  padding: '0.15rem 0.6rem',
                  border: '1px solid var(--theme-elevation-150)',
                  borderRadius: 'var(--style-radius-s, 3px)',
                  background: width === option ? 'var(--theme-elevation-150)' : 'transparent',
                  color: 'var(--theme-text)',
                  font: 'inherit',
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                }}
              >
                {option === 'desktop' ? 'Desktop' : 'Phone'}
              </button>
            ))}
          </div>
        )}
      </div>

      {hasHtml ? (
        <>
          {/* The outer box is what the reader resizes; the frame fills it. */}
          <div
            style={{
              height: 640,
              minHeight: 200,
              resize: 'vertical',
              overflow: 'hidden',
              display: 'flex',
              justifyContent: 'center',
              border: '1px solid var(--theme-elevation-150)',
              borderRadius: 'var(--style-radius-m, 4px)',
              background: 'var(--theme-elevation-50)',
              // Room for the browser's resize handle, which the frame would otherwise cover.
              paddingBottom: 14,
            }}
          >
            <iframe
              title="Email preview"
              sandbox={EMAIL_PREVIEW_SANDBOX}
              srcDoc={srcDoc}
              style={{
                width: '100%',
                maxWidth: WIDTHS[width],
                height: '100%',
                border: 0,
                // A mail that sets no background of its own gets a white page and dark text, as
                // in a mail client, also when the admin panel is in its dark theme.
                background: '#fff',
                colorScheme: 'light',
              }}
            />
          </div>
          <p
            style={{
              margin: '0.5rem 0 0',
              color: 'var(--theme-elevation-500)',
              fontSize: '0.8rem',
            }}
          >
            Links open in a new tab. Scripts and forms in the email do not run.
          </p>
        </>
      ) : hasText ? (
        <pre
          data-testid="email-preview-text"
          style={{
            margin: 0,
            padding: '1rem',
            maxHeight: 640,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            border: '1px solid var(--theme-elevation-150)',
            borderRadius: 'var(--style-radius-m, 4px)',
            background: 'var(--theme-elevation-50)',
            color: 'var(--theme-text)',
            fontFamily: 'var(--font-mono)',
            fontSize: '0.85rem',
          }}
        >
          {text}
        </pre>
      ) : (
        <p style={{ margin: 0, color: 'var(--theme-elevation-500)' }}>This email has no body.</p>
      )}
    </div>
  )
}
