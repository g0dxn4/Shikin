import { createContext, useContext, useEffect } from 'react'

/** Starts a hold on the account pane's layout; the returned function ends it. */
type HoldAccountPane = () => () => void

/**
 * Lets a dialog opened from the account pane keep the pane's layout (docked or sheet) until it
 * closes, so a resize across the docking breakpoint never remounts the dialog and loses a draft.
 * Outside the Accounts page there is no layout to hold.
 */
export const AccountPaneHoldContext = createContext<HoldAccountPane>(() => () => {})

/** Holds the account pane's layout while `open`. */
export function useAccountPaneHold(open: boolean) {
  const hold = useContext(AccountPaneHoldContext)
  useEffect(() => (open ? hold() : undefined), [hold, open])
}
