import "server-only";
import { createHmac, randomBytes } from "node:crypto";
import { clientIpFromHeaders } from "@/lib/iphash";
import { hasOptOutSignal } from "./traffic-class";

// Used only when IP_HASH_SALT is unset (dev): codes then last one process.
const FALLBACK_SECRET = randomBytes(32).toString("hex");

const SYDNEY_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" });

/** The Sydney calendar day, `YYYY-MM-DD`. */
export function sydneyDay(now: Date = new Date()): string {
  return SYDNEY_DAY.format(now);
}

/**
 * The visit code: HMAC(day key, IP + user agent), 32 hex characters. The day
 * key is derived from the server secret and the Sydney date, so the same
 * visitor gets a new code every day; neither the address nor the user agent
 * is stored. Null when the browser sends Global Privacy Control / Do Not
 * Track, or there is no client address.
 */
export function visitSessionId(headers: Headers, now: Date = new Date()): string | null {
  if (hasOptOutSignal(headers)) return null;
  const ip = clientIpFromHeaders(headers);
  if (!ip) return null;
  const secret = process.env.IP_HASH_SALT || FALLBACK_SECRET;
  const dayKey = createHmac("sha256", secret).update(`visit:${sydneyDay(now)}`).digest();
  return createHmac("sha256", dayKey).update(`${ip}\n${headers.get("user-agent") ?? ""}`).digest("hex").slice(0, 32);
}
