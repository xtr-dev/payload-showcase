import type { BadgeTone } from '@/components/ui'
import type { Invoice } from '@/payload-types'

/**
 * How an invoice's status is worded and coloured for the member, in the invoice list of My
 * studio and on the invoice's own page.
 */
export const INVOICE_STATUS: Record<Invoice['status'], { label: string; tone: BadgeTone }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  open: { label: 'Open', tone: 'warning' },
  paid: { label: 'Paid', tone: 'success' },
  void: { label: 'Void', tone: 'neutral' },
  uncollectible: { label: 'Uncollectible', tone: 'danger' },
}
