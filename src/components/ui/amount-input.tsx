import * as React from 'react'

import { Input } from '@/components/ui/input'

/**
 * A typed amount, read by `@/lib/amount-input` in every language: a point before the decimals,
 * commas only between thousands. A text field, so the browser never reinterprets separators.
 */
const AmountInput = React.forwardRef<
  HTMLInputElement,
  Omit<React.ComponentProps<'input'>, 'type' | 'inputMode'>
>((props, ref) => (
  <Input
    ref={ref}
    type="text"
    inputMode="decimal"
    autoComplete="off"
    spellCheck={false}
    {...props}
  />
))
AmountInput.displayName = 'AmountInput'

export { AmountInput }
