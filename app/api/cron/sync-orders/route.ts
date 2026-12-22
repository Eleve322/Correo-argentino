import { timingSafeEqual } from "node:crypto";
import { POST as syncOrders } from "@/app/api/shipping/sync-orders/route";
import { shopifyAdminFetch } from "@/lib/shopify-admin";
import { claimUnimportedOrder } from "@/lib/shipment-claim";
import { DEFAULT_SYNC_START, isScheduledCandidate, type ScheduledOrder } from "@/lib/scheduled-sync-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const supplied = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

type Page = {
  orders: {
    nodes: ScheduledOrder[];
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  };
};

const ORDER_QUERY = `query ScheduledOrders($after: String, $filter: String!) {
  orders(first: 100, after: $after, query: $filter, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name createdAt closed cancelledAt displayFinancialStatus displayFulfillmentStatus note
      shippingLine { title code }
      shippingAddress { address1 zip provinceCode }
      shipment: metafield(namespace: "correo_argentino", key: "shipment_id") { value }
      imported: metafield(namespace: "correo_argentino", key: "imported_at") { value }
      claim: metafield(namespace: "correo_argentino", key: "automation_claim") { value }
      fulfillmentOrders(first: 20) {
        pageInfo { hasNextPage }
        nodes { status assignedLocation { name } }
      }
    }
  }
}`;

export async function GET(request: Request) {
  if (!process.env.CRON_SECRET) return Response.json({ error: "Cron secret not configured" }, { status: 503 });
  if (!authorized(request)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (process.env.AUTO_SYNC_ENABLED === "false") return Response.json({ status: "disabled" });

  const start = process.env.AUTO_SYNC_START_AT || DEFAULT_SYNC_START;
  if (!Number.isFinite(Date.parse(start))) {
    return Response.json({ error: "Invalid AUTO_SYNC_START_AT" }, { status: 503 });
  }
  const since = new Date(start).toISOString();
  const filter = `financial_status:paid fulfillment_status:unfulfilled created_at:>='${since}'`;
  const deadline = Date.now() + 240_000;
  const counts = { scanned: 0, imported: 0, skipped: 0, review: 0 };
  let cursor: string | null = null;
  let truncated = false;

  try {
    do {
      const page: Page = await shopifyAdminFetch<Page>(ORDER_QUERY, { after: cursor, filter });
      for (const order of page.orders.nodes) {
        if (Date.now() >= deadline || counts.imported + counts.review >= 10) {
          truncated = true;
          break;
        }
        counts.scanned++;
        if (!isScheduledCandidate(order, since)) {
          counts.skipped++;
          continue;
        }
        try {
          if (!await claimUnimportedOrder(order.id, "cron")) {
            counts.skipped++;
            continue;
          }
          // Relee estado y sucursales antes de importar. Nunca solicita force.
          const response = await syncOrders(new Request("http://localhost/api/shipping/sync-orders", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              exactOrderName: order.name.slice(1),
              requireVerifiedBranches: true,
            }),
          }));
          const result = await response.json() as {
            results?: { orderName: string; status: string }[];
          };
          const rows = result.results || [];
          if (response.ok && rows.length > 0 &&
              rows.every((row) => row.status === "imported")) {
            counts.imported++;
          } else {
            // La reserva queda vigente para evitar repetir un envío ambiguo.
            counts.review++;
          }
        } catch {
          counts.review++;
        }
      }
      if (truncated || !page.orders.pageInfo.hasNextPage) break;
      const next = page.orders.pageInfo.endCursor;
      if (!next || next === cursor) throw new Error("Invalid pagination");
      cursor = next;
    } while (Date.now() < deadline);
    if (Date.now() >= deadline) truncated = true;
    console.info("[Correo cron]", { ...counts, truncated });
    return Response.json({ status: "ok", ...counts, truncated });
  } catch {
    console.error("[Correo cron] Shopify scan failed", counts);
    return Response.json({ status: "error", ...counts, truncated: true }, { status: 502 });
  }
}
