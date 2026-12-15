// ============================================================================
// Artículos de los pedidos con su TIPO de producto de Shopify
//
// Se usa para elegir bolsa o caja (lib/packages.ts). Va en una consulta
// aparte y chica, de a 10 pedidos, para no agrandar las consultas que ya
// existen. Nunca lanza error: si falla, devuelve un mapa vacío y quien llama
// usa solo los nombres de los productos.
// ============================================================================

import { shopifyAdminFetch } from "@/lib/shopify-admin";
import type { PackageItem } from "@/lib/packages";

export interface OrderItem extends PackageItem {
  lineItemId: string;
}

function toOrderGid(id: string | number): string {
  const s = String(id);
  return s.startsWith("gid://") ? s : `gid://shopify/Order/${s}`;
}

/** Mapa: GID del pedido → artículos (título, cantidad, tipo de producto). */
export async function fetchOrderItems(
  orderIds: (string | number)[]
): Promise<Map<string, OrderItem[]>> {
  const result = new Map<string, OrderItem[]>();
  const ids = [...new Set(orderIds.map(toOrderGid))];
  if (ids.length === 0) return result;

  const query = `query ($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Order {
        id
        lineItems(first: 30) {
          edges { node { id title vendor quantity product { productType } } }
        }
      }
    }
  }`;
  type Node = {
    id?: string;
    lineItems?: {
      edges: {
        node: { id: string; title: string; vendor: string | null; quantity: number; product: { productType: string } | null };
      }[];
    };
  } | null;

  try {
    for (let i = 0; i < ids.length; i += 10) {
      const data = await shopifyAdminFetch<{ nodes: Node[] }>(query, { ids: ids.slice(i, i + 10) });
      for (const node of data.nodes) {
        if (!node?.id || !node.lineItems) continue;
        result.set(
          node.id,
          node.lineItems.edges.map(({ node: li }) => ({
            lineItemId: li.id,
            title: li.title,
            vendor: li.vendor,
            quantity: li.quantity,
            productType: li.product?.productType || "",
          }))
        );
      }
    }
  } catch (err) {
    console.warn("[Items] No se pudieron leer los tipos de producto:", err);
  }
  return result;
}
