// G37 UI review — which state /one-click-report/success shows (pure, tested).

/**
 * Pure: which state the page shows. A Stripe redirect always carries
 * `session_id` (legacy) or `order` + `session_id` (G37); with neither,
 * nothing proves a payment → the neutral "Looking for your order?" state.
 */
export function successPageState(params: { order: string | null; session: string | null }): "receipt" | "neutral" {
  return params.order || params.session ? "receipt" : "neutral";
}
