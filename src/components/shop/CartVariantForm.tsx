'use client'

import { useActionState } from 'react'

import { Button, SelectField } from '@/components/ui'

import { chooseCartLineVariantAction, type CartFormState } from './actions'

/**
 * The glaze picker of a cart line that was stored without a glaze, for a product that comes in
 * several. Picking one replaces the line with the same quantity in that glaze. Which cart the
 * line belongs to is decided on the server from the visitor's cookie.
 */
export const CartVariantForm = ({
  productId,
  choices,
  label,
}: {
  productId: number
  /** The product's glazes with their price as text; a sold-out one is shown and cannot be picked. */
  choices: { name: string; priceLabel: string; available: boolean }[]
  /** Product name, for the controls' accessible names. */
  label: string
}) => {
  const [state, action, pending] = useActionState<CartFormState, FormData>(
    chooseCartLineVariantAction,
    {},
  )
  const firstAvailable = choices.find((choice) => choice.available)
  return (
    <form action={action} className="flex flex-wrap items-end gap-2" data-testid="choose-glaze">
      <input type="hidden" name="productId" value={productId} />
      <SelectField
        id={`glaze-${productId}`}
        name="variant"
        label="Glaze"
        aria-label={`Glaze for ${label}`}
        defaultValue={firstAvailable?.name ?? ''}
        className="w-56 max-w-full"
      >
        {choices.map((choice) => (
          <option key={choice.name} value={choice.name} disabled={!choice.available}>
            {choice.name} · {choice.available ? choice.priceLabel : 'sold out'}
          </option>
        ))}
      </SelectField>
      <Button
        type="submit"
        variant="outline"
        disabled={pending || !firstAvailable}
        aria-label={`Choose this glaze for ${label}`}
      >
        Choose
      </Button>
      {state.error && (
        <p role="alert" className="w-full text-sm font-medium text-danger">
          {state.error}
        </p>
      )}
    </form>
  )
}
