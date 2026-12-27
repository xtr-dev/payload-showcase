import type { BadgeTone } from '@/components/ui'
import type { Order } from '@/payload-types'

/** How an order's status is worded and coloured for customers. */
export const ORDER_STATUS: Record<Order['status'], { label: string; tone: BadgeTone }> = {
  pending: { label: 'Awaiting payment', tone: 'warning' },
  processing: { label: 'Paid', tone: 'success' },
  shipped: { label: 'Shipped', tone: 'glaze' },
  delivered: { label: 'Delivered', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  refunded: { label: 'Refunded', tone: 'neutral' },
}

/**
 * The status a customer sees for an order. An order paid in part (`paymentStatus:
 * partially_paid`) stays `pending` until its payments reach the total, so it gets its own label
 * instead of "Awaiting payment", which would suggest nothing was paid yet.
 */
export const orderStatusOf = (
  order: Pick<Order, 'status' | 'paymentStatus'>,
): { label: string; tone: BadgeTone } =>
  order.status === 'pending' && order.paymentStatus === 'partially_paid'
    ? { label: 'Partly paid', tone: 'warning' }
    : ORDER_STATUS[order.status]
