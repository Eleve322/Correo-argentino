// ============================================================================
// División de pedidos en varias etiquetas (proveedores ROJOS)
//
// Las sucursales ROJAS (🔴) son proveedores que despachan directo. Si un
// pedido tiene productos de una sucursal roja, se genera una etiqueta aparte
// por cada proveedor rojo ("NTF #213284") y otra para lo que sale de nuestro
// depósito ("#213284 VERDE"). Cada etiqueta lleva el peso y el valor de sus
// propios artículos.
//
// Si el pedido no tiene nada rojo, o no se puede leer Shopify, se devuelve
// null y se importa igual que siempre (una sola etiqueta).
// ============================================================================

import { shopifyAdminFetch } from "@/lib/shopify-admin";
import { branchColor, orderBranchLabel } from "@/lib/branch-status";
import type { PackageItem } from "@/lib/packages";

/** Peso por artículo cuando Shopify no lo tiene cargado (igual que la sync). */
const DEFAULT_UNIT_GRAMS = 400;
const MIN_PART_GRAMS = 200;

export interface ShipmentPart {
  /** Nombre del proveedor rojo ("NTF"), o null para la parte de nuestro depósito */
  prefix: string | null;
  /** Rótulo de color de la parte propia (VERDE / AMARILLO / ...), null en las rojas */
  label: string | null;
  /** Sufijo para el extOrderId ("NTF"), "" en la parte propia */
  extSuffix: string;
  weightGrams: number;
  declaredValue: number;
  itemCount: number;
  locations: string[];
  /** Artículos de esta etiqueta (para elegir bolsa o caja) */
  items: (PackageItem & { lineItemId: string })[];
}

export interface FulfillmentOrderInput {
  status: string;
  locationName: string;
  lines: {
    lineItemId: string;
    lineItemQuantity: number;
    title?: string;
    vendor?: string | null;
    quantity: number;
    unitGrams: number | null;
    unitPrice: number;
  }[];
}

/** Saca emojis y espacios: "🔴NTF" → "NTF". */
export function cleanLocationName(name: string): string {
  return name
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** "BLOQUE DISTRIBUTION" → "BLOQUEDISTRIBUTION" (para el extOrderId). */
function extSlug(name: string): string {
  return cleanLocationName(name)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function toGrams(value: number, unit: string): number {
  switch (unit) {
    case "KILOGRAMS":
      return value * 1000;
    case "POUNDS":
      return value * 453.592;
    case "OUNCES":
      return value * 28.3495;
    default:
      return value; // GRAMS
  }
}

/**
 * Arma las partes a partir de las órdenes de preparación de Shopify.
 * Devuelve null si no hay ninguna sucursal roja (no hay que dividir).
 * Exportada aparte para poder probarla sin Shopify.
 */
export function buildShipmentParts(fulfillmentOrders: FulfillmentOrderInput[]): ShipmentPart[] | null {
  const usable = fulfillmentOrders.filter((fo) => fo.status !== "CANCELLED" && fo.locationName);

  // Cada artículo se cuenta una sola vez: primero las preparaciones abiertas,
  // después las cerradas (Shopify a veces repite líneas en preparaciones
  // cerradas). Dentro de cada grupo, la más nueva primero.
  const active = usable.filter((fo) => fo.status !== "CLOSED").reverse();
  const closed = usable.filter((fo) => fo.status === "CLOSED").reverse();

  const remaining = new Map<string, number>();
  type Line = PackageItem & { lineItemId: string };
  type Alloc = { grams: number; value: number; items: number; lines: Line[] };
  const byLocation = new Map<string, Alloc>();

  for (const fo of [...active, ...closed]) {
    for (const line of fo.lines) {
      if (!remaining.has(line.lineItemId)) remaining.set(line.lineItemId, line.lineItemQuantity);
      const left = remaining.get(line.lineItemId) ?? 0;
      const qty = Math.min(line.quantity, left);
      if (qty <= 0) continue;
      remaining.set(line.lineItemId, left - qty);

      const unitGrams = line.unitGrams && line.unitGrams > 0 ? line.unitGrams : DEFAULT_UNIT_GRAMS;
      const a = byLocation.get(fo.locationName) ?? { grams: 0, value: 0, items: 0, lines: [] };
      a.lines.push({ lineItemId: line.lineItemId, title: line.title || "", vendor: line.vendor, quantity: qty });
      a.grams += unitGrams * qty;
      a.value += line.unitPrice * qty;
      a.items += qty;
      byLocation.set(fo.locationName, a);
    }
  }

  const locations = [...byLocation.keys()];
  const red = locations.filter((l) => branchColor(l) === "ROJO");
  if (red.length === 0) return null;

  const parts: ShipmentPart[] = [];

  // Una etiqueta por cada proveedor rojo
  for (const loc of red) {
    const a = byLocation.get(loc)!;
    parts.push({
      prefix: cleanLocationName(loc).toUpperCase(),
      label: null,
      extSuffix: extSlug(loc),
      weightGrams: Math.max(Math.round(a.grams), MIN_PART_GRAMS),
      declaredValue: Math.round(a.value * 100) / 100,
      itemCount: a.items,
      locations: [loc],
      items: a.lines,
    });
  }

  // Una etiqueta para todo lo que sale de nuestro depósito
  const own = locations.filter((l) => branchColor(l) !== "ROJO");
  if (own.length > 0) {
    const sum = own.reduce(
      (acc, l) => {
        const a = byLocation.get(l)!;
        return {
          grams: acc.grams + a.grams,
          value: acc.value + a.value,
          items: acc.items + a.items,
          lines: [...acc.lines, ...a.lines],
        };
      },
      { grams: 0, value: 0, items: 0, lines: [] as Line[] }
    );
    parts.unshift({
      prefix: null,
      label: orderBranchLabel(own),
      extSuffix: "",
      weightGrams: Math.max(Math.round(sum.grams), MIN_PART_GRAMS),
      declaredValue: Math.round(sum.value * 100) / 100,
      itemCount: sum.items,
      locations: own,
      items: sum.lines,
    });
  }

  return parts;
}

/**
 * Lee el pedido en Shopify y devuelve las partes, o null si no hay que
 * dividir o si la consulta falla (en ese caso se importa como siempre).
 */
export async function fetchShipmentParts(orderId: string | number): Promise<ShipmentPart[] | null> {
  const gid = String(orderId).startsWith("gid://") ? String(orderId) : `gid://shopify/Order/${orderId}`;
  try {
    const query = `query ($id: ID!) {
      order(id: $id) {
        fulfillmentOrders(first: 15) {
          edges { node {
            status
            assignedLocation { name }
            lineItems(first: 40) {
              edges { node {
                totalQuantity
                weight { unit value }
                lineItem { id title vendor quantity originalUnitPriceSet { shopMoney { amount } } }
              } }
            }
          } }
        }
      }
    }`;
    type Data = {
      order: {
        fulfillmentOrders: {
          edges: {
            node: {
              status: string;
              assignedLocation: { name: string | null } | null;
              lineItems: {
                edges: {
                  node: {
                    totalQuantity: number;
                    weight: { unit: string; value: number } | null;
                    lineItem: {
                      id: string;
                      title: string;
                      vendor: string | null;
                      quantity: number;
                      originalUnitPriceSet: { shopMoney: { amount: string } };
                    };
                  };
                }[];
              };
            };
          }[];
        };
      } | null;
    };

    const data = await shopifyAdminFetch<Data>(query, { id: gid });
    if (!data.order) return null;

    const fos: FulfillmentOrderInput[] = data.order.fulfillmentOrders.edges.map(({ node }) => ({
      status: node.status,
      locationName: node.assignedLocation?.name || "",
      lines: node.lineItems.edges.map(({ node: li }) => ({
        lineItemId: li.lineItem.id,
        lineItemQuantity: li.lineItem.quantity,
        title: li.lineItem.title,
        vendor: li.lineItem.vendor,
        quantity: li.totalQuantity,
        unitGrams: li.weight ? toGrams(li.weight.value, li.weight.unit) : null,
        unitPrice: parseFloat(li.lineItem.originalUnitPriceSet.shopMoney.amount) || 0,
      })),
    }));

    return buildShipmentParts(fos);
  } catch (err) {
    console.warn(`[Split] No se pudo leer el pedido ${gid} para dividir etiquetas:`, err);
    return null;
  }
}
