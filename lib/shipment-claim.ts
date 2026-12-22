import { shopifyAdminFetch } from "./shopify-admin";

// Una marca permanente impide reintentos automáticos después de una respuesta
// ambigua. Los casos incompletos se revisan antes de liberar la marca.
export async function claimUnimportedOrder(orderId: string, source: "webhook" | "cron"): Promise<boolean> {
  const id = String(orderId).startsWith("gid://")
    ? String(orderId)
    : `gid://shopify/Order/${orderId}`;
  const data = await shopifyAdminFetch<{
    order: {
      closed: boolean;
      cancelledAt: string | null;
      displayFinancialStatus: string;
      displayFulfillmentStatus: string;
      note: string | null;
      shipment: { value: string } | null;
      imported: { value: string } | null;
      claim: { value: string } | null;
    } | null;
  }>(`query ShipmentClaimOrder($id: ID!) {
    order(id: $id) {
      closed cancelledAt displayFinancialStatus displayFulfillmentStatus note
      shipment: metafield(namespace: "correo_argentino", key: "shipment_id") { value }
      imported: metafield(namespace: "correo_argentino", key: "imported_at") { value }
      claim: metafield(namespace: "correo_argentino", key: "automation_claim") { value }
    }
  }`, { id });
  const order = data.order;
  if (!order || order.closed || order.cancelledAt ||
      order.displayFinancialStatus !== "PAID" ||
      order.displayFulfillmentStatus !== "UNFULFILLED" ||
      order.shipment || order.imported || order.claim ||
      /Correo Argentino\s*-\s*Env[ií]o importado/i.test(order.note || "")) return false;

  const result = await shopifyAdminFetch<{
    metafieldsSet: { metafields: { id: string }[] | null; userErrors: { message: string }[] };
  }>(`mutation ClaimShipment($fields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $fields) {
      metafields { id }
      userErrors { message }
    }
  }`, {
    fields: [{
      ownerId: id,
      namespace: "correo_argentino",
      key: "automation_claim",
      type: "single_line_text_field",
      value: `${source} ${new Date().toISOString()}`,
      compareDigest: null,
    }],
  });
  return result.metafieldsSet.userErrors.length === 0 &&
    (result.metafieldsSet.metafields?.length ?? 0) === 1;
}
