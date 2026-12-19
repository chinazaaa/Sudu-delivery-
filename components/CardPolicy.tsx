"use client";

import { createContext, useContext } from "react";

/**
 * Whether the shop is taking card payment, for every checkout on the site.
 *
 * Said once in the layout from the admin switch, so a checkout never has to
 * be handed it. On unless told otherwise, because a page rendered outside
 * the layout is the shop as it was.
 */
const CardContext = createContext(true);

export function CardPolicy({ on, children }: { on: boolean; children: React.ReactNode }) {
  return <CardContext.Provider value={on}>{children}</CardContext.Provider>;
}

export function useCardOn(): boolean {
  return useContext(CardContext);
}
