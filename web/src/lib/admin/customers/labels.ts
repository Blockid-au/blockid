// Client-safe half of ./build (which uses node:crypto).

export type CustomerStatus = "returning" | "new" | "once";
export const STATUS_LABEL: Record<CustomerStatus, string> = {
  returning: "Came back",
  new: "New (last 30 days)",
  once: "One day only",
};

export interface CustomerRow {
  key: string;
  /** Address, or null for a consented visitor we have no address for. */
  email: string | null;
  account: boolean;
  plan: string | null;
  status: CustomerStatus;
  /** Distinct Sydney days with recorded activity. */
  activeDays: number;
  firstSeen: string;
  lastSeen: string;
  source: string | null;
  country: string | null;
  submissions: number;
  pageViews: number;
  payments: number;
  paidCents: number;
}
