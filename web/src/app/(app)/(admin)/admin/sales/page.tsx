// /admin/sales → /admin/leads (G37 D36). The old "Sales Pipeline" page read
// leads.status / leads.notes, which never existed (P1: always empty); the
// leads inbox replaces it. Kept as a permanent redirect so bookmarks and the
// G26 page-sweep entry still land somewhere useful.

import { permanentRedirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default function AdminSalesRedirect(): never {
  permanentRedirect("/admin/leads");
}
