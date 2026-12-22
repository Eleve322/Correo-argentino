import { branchColor } from "./branch-status";

export const DEFAULT_SYNC_START = "2026-12-21T19:42:18Z";

export interface ScheduledOrder {
  id: string;
  name: string;
  createdAt: string;
  closed: boolean;
  cancelledAt: string | null;
  displayFinancialStatus: string;
  displayFulfillmentStatus: string;
  note: string | null;
  shippingLine: { title: string; code: string | null } | null;
  shippingAddress: { address1: string; zip: string; provinceCode: string } | null;
  shipment: { value: string } | null;
  imported: { value: string } | null;
  claim: { value: string } | null;
  fulfillmentOrders: {
    pageInfo: { hasNextPage: boolean };
    nodes: { status: string; assignedLocation: { name: string } | null }[];
  };
}

export function isScheduledCandidate(order: ScheduledOrder, start: string): boolean {
  if (!/^#\d+$/.test(order.name) || !Number.isFinite(Date.parse(start)) ||
      !Number.isFinite(Date.parse(order.createdAt)) || Date.parse(order.createdAt) < Date.parse(start) ||
      order.closed || order.cancelledAt || order.displayFinancialStatus !== "PAID" ||
      order.displayFulfillmentStatus !== "UNFULFILLED" ||
      order.shipment || order.imported || order.claim ||
      /Correo Argentino\s*-\s*Env[ií]o importado/i.test(order.note || "") ||
      !order.shippingAddress?.address1 || !order.shippingAddress.zip ||
      !order.shippingAddress.provinceCode) return false;

  const line = order.shippingLine;
  if (!line || !/correo[ -]argentino/i.test(`${line.title} ${line.code || ""}`)) return false;
  if (/sucursal|suc\./i.test(line.title) &&
      !/correo-argentino-sucursal-(?:cl[aá]sico-)?[^\s]+/i.test(line.code || "")) return false;

  const fulfillment = order.fulfillmentOrders;
  if (fulfillment.pageInfo.hasNextPage) return false;
  const active = fulfillment.nodes.filter((item) => item.status !== "CLOSED" && item.status !== "CANCELLED");
  return active.length > 0 && active.every((item) =>
    item.status === "OPEN" && !!item.assignedLocation?.name &&
    branchColor(item.assignedLocation.name) !== null
  );
}
