// The G42 half of account erasure: what a person submitted (`intake_records`),
// the browsers linked to them (`customer_identities`) and their visit rows.
//
// It lives in the app because the live `erase_account()` does not know these
// tables until pending-authority/0491 is approved, and nobody's submissions
// may be stored without a way to erase them. eraseAccount() runs it before the
// RPC and stops if it fails; every step can be repeated, and the links that
// say which browser is whose go last. With 0491 applied the RPC finds nothing
// left to do. scripts/db/erase-account.mjs has the same rules in SQL.

import { cleanEmail, isMissingTable } from "@/lib/analytics/identity";

export interface VisitorEraseDb {
  from(table: string): any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

interface Link {
  visitor_id: string;
  user_id: string | null;
  email: string | null;
}

type Reply = { data?: unknown; error: { code?: string; message?: string } | null; count?: number | null };

const CHUNK = 100;

/** Rows removed per table. Throws on any failure except a table that is not there yet. */
export async function eraseVisitorRecords(db: VisitorEraseDb, who: { userId: string; email: string | null }): Promise<Record<string, number>> {
  const removed: Record<string, number> = {};
  const email = cleanEmail(who.email);

  async function run(table: string, query: PromiseLike<Reply>): Promise<Reply> {
    const reply = await query;
    if (reply.error && !isMissingTable(reply.error)) throw new Error(`${table}: ${reply.error.code ?? "unknown"}`);
    return reply;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function drop(table: string, scope: (q: any) => any): Promise<void> {
    const { count } = await run(table, scope(db.from(table).delete({ count: "exact" })));
    removed[table] = (removed[table] ?? 0) + (count ?? 0);
  }
  const links = async (column: "user_id" | "email" | "visitor_id", values: string[]): Promise<Link[]> => {
    const out: Link[] = [];
    for (let i = 0; i < values.length; i += CHUNK) {
      const { data } = await run("customer_identities", db.from("customer_identities").select("visitor_id, user_id, email").in(column, values.slice(i, i + CHUNK)));
      out.push(...((data as Link[] | null) ?? []));
    }
    return out;
  };

  // Browsers linked to this person and to nobody else. A shared browser's
  // unnamed rows may be somebody else's, so they stay.
  const mine = [...(await links("user_id", [who.userId])), ...(email ? await links("email", [email]) : [])];
  const all = await links("visitor_id", [...new Set(mine.map((l) => l.visitor_id))]);
  const shared = new Set(
    all.filter((l) => (l.user_id ? l.user_id !== who.userId : l.email !== null && l.email !== email)).map((l) => l.visitor_id),
  );
  const own = [...new Set(mine.map((l) => l.visitor_id))].filter((id) => !shared.has(id));

  await drop("intake_records", (q) => q.eq("user_id", who.userId));
  if (email) await drop("intake_records", (q) => q.eq("email", email));
  await drop("analytics_events", (q) => q.eq("source", "web").eq("user_id", who.userId));
  for (let i = 0; i < own.length; i += CHUNK) {
    const ids = own.slice(i, i + CHUNK);
    await drop("intake_records", (q) => q.in("visitor_id", ids).is("user_id", null).is("email", null));
    await drop("analytics_events", (q) => q.eq("source", "web").in("params->>visitor_id", ids));
    await drop("customer_identities", (q) => q.in("visitor_id", ids));
  }
  await drop("customer_identities", (q) => q.eq("user_id", who.userId));
  if (email) await drop("customer_identities", (q) => q.eq("email", email));
  return removed;
}
