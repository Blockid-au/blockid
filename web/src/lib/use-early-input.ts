"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** What the DOM holds, when it differs from what React rendered; null = nothing to keep. Pure; exported for tests. */
export function earlyValue<T extends string | boolean>(el: { value: string; checked?: boolean }, rendered: T): T | null {
  if (typeof rendered === "boolean") return el.checked === rendered ? null : (Boolean(el.checked) as T);
  return el.value === "" || el.value === rendered ? null : (el.value as T);
}

/**
 * Keeps what was typed, ticked or autofilled into a server-rendered controlled
 * field before React attached (G42-E). React hydrates with the initial state
 * and the next render writes that state over the field, so on a slow phone the
 * visitor watched their e-mail or description vanish. The first layout effect
 * runs before that write: whatever the field holds becomes the state. On a
 * client-only mount the two are equal and nothing happens.
 */
export function useEarlyInput<E extends Field, T extends string | boolean = string>(
  rendered: T,
  keep: (value: T) => void,
  existing?: RefObject<E | null>,
): RefObject<E | null> {
  const own = useRef<E | null>(null);
  const ref = existing ?? own;
  useLayoutEffect(() => {
    const early = ref.current ? earlyValue(ref.current, rendered) : null;
    if (early !== null) keep(early);
    // Mount only: after that React owns the field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return ref;
}
