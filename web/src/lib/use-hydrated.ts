"use client";

import { useSyncExternalStore } from "react";

const subscribeNever = () => () => {};

/**
 * False in the server HTML, true once React has attached the event handlers.
 * Disable a server-rendered control with it when a click before hydration
 * would otherwise be lost silently.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribeNever, () => true, () => false);
}
