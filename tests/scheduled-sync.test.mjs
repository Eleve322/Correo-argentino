import assert from "node:assert/strict";
import test from "node:test";
import policy from "../lib/scheduled-sync-policy.ts";
const { isScheduledCandidate } = policy;

const start = "2026-12-21T19:42:18Z";
const order = () => ({
  id: "gid://shopify/Order/123", name: "#123", createdAt: "2026-12-21T20:00:00Z",
  closed: false, cancelledAt: null, displayFinancialStatus: "PAID",
  displayFulfillmentStatus: "UNFULFILLED", note: null,
  shippingLine: { title: "Envío a domicilio — Correo Argentino", code: "correo-argentino-domicilio" },
  shippingAddress: { address1: "Calle 123", zip: "1000", provinceCode: "C" },
  shipment: null, imported: null, claim: null,
  fulfillmentOrders: { pageInfo: { hasNextPage: false }, nodes: [
    { status: "OPEN", assignedLocation: { name: "DEPOSITO MARTINEZ" } },
  ] },
});

test("acepta pedidos nuevos verificados", () => {
  assert.equal(isScheduledCandidate(order(), start), true);
});
test("omite anteriores, cancelados, pagados a medias y reservas", () => {
  for (const change of [
    { createdAt: "2026-12-20T00:00:00Z" }, { cancelledAt: start }, { closed: true },
    { displayFinancialStatus: "PARTIALLY_PAID" }, { displayFulfillmentStatus: "ON_HOLD" },
    { shipment: { value: "123" } }, { imported: { value: start } }, { claim: { value: "cron" } },
    { note: "Correo Argentino - Envío importado" }, { shippingAddress: null },
  ]) assert.equal(isScheduledCandidate({ ...order(), ...change }, start), false);
});
test("requiere sucursal identificada y ubicaciones conocidas", () => {
  const o = order();
  o.shippingLine = { title: "Sucursal Correo Argentino", code: null };
  assert.equal(isScheduledCandidate(o, start), false);
  o.shippingLine.code = "correo-argentino-sucursal-123";
  assert.equal(isScheduledCandidate(o, start), true);
  o.fulfillmentOrders.nodes[0].assignedLocation.name = "Desconocida";
  assert.equal(isScheduledCandidate(o, start), false);
  o.fulfillmentOrders.nodes[0].assignedLocation.name = "NTF";
  assert.equal(isScheduledCandidate(o, start), true);
  o.fulfillmentOrders.pageInfo.hasNextPage = true;
  assert.equal(isScheduledCandidate(o, start), false);
});
