// ============================================================================
// POST /api/shipping/sync-orders
// Manually sync today's Correo Argentino orders into MiCorreo
// Used to catch up on orders that the webhook missed
// ============================================================================

import { NextResponse } from "next/server";
import { importShipmentWithLabelFallback, buildShipmentRequest, parseShippingLine } from "@/lib/micorreo";
import { fetchOrderBranches } from "@/lib/order-branches";
import { fetchShipmentParts } from "@/lib/order-split";
import { branchColor } from "@/lib/branch-status";
import { packageDimensions, manualPackageItems, parseManualDimensions } from "@/lib/packages";
import { fetchOrderItems } from "@/lib/order-items";
import { shopifyAdminFetch, addOrderMetafield, updateOrderNote } from "@/lib/shopify-admin";

interface SyncResult {
  orderName: string;
  status: "imported" | "skipped" | "error";
  reason?: string;
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const daysBack = body.daysBack || 1;
    const forceReimport = body.force === true;
    const selectedOrderIds: string[] | undefined = body.orderIds;
    const exactOrderNameInput: string | undefined = body.exactOrderName;
    // Medidas cargadas a mano (cm) para productos sin medida conocida
    const manualDims = parseManualDimensions(body.manualDimensions);
    let exactOrderName = exactOrderNameInput;
    let orderSuffix = "";
    if (exactOrderNameInput && exactOrderNameInput.includes("-")) {
      const parts = exactOrderNameInput.split("-");
      orderSuffix = "-" + parts.slice(1).join("-");
      exactOrderName = parts[0];
    }

    // 1. Calculate date range
    const sinceDate = new Date();
    sinceDate.setDate(sinceDate.getDate() - daysBack);
    const sinceISO = sinceDate.toISOString();

    console.log(`ðŸ”„ Syncing orders since ${sinceISO}...`);

    // 2. Fetch recent UNFULFILLED + PAID orders from Shopify via GraphQL
    // If exactOrderName is provided, query specifically for that order bypassing dates
    const shopifyQuery = exactOrderName 
      ? `name:${exactOrderName}`
      : `financial_status:paid fulfillment_status:unfulfilled created_at:>='${sinceISO}'`;

    const query = `{
      orders(first: 50, query: "${shopifyQuery}", sortKey: CREATED_AT, reverse: true) {
        edges {
          node {
            id
            name
            email
            createdAt
            displayFulfillmentStatus
            totalPriceSet { shopMoney { amount } }
            note
            shippingAddress {
              firstName
              lastName
              address1
              address2
              city
              province
              provinceCode
              zip
              phone
            }
            shippingLines(first: 3) {
              edges {
                node { title code }
              }
            }
            lineItems(first: 50) {
              edges {
                node {
                  title
                  vendor
                  quantity
                  originalUnitPriceSet { shopMoney { amount } }
                }
              }
            }
            metafields(first: 10, keys: ["correo_argentino.shipment_id", "correo_argentino.imported_at"]) {
              edges {
                node { namespace key value }
              }
            }
          }
        }
      }
    }`;

    type OrderEdge = {
      node: {
        id: string;
        name: string;
        email: string;
        createdAt: string;
        displayFulfillmentStatus: string;
        totalPriceSet: { shopMoney: { amount: string } };
        note: string | null;
        shippingAddress: {
          firstName: string;
          lastName: string;
          address1: string;
          address2: string | null;
          city: string;
          province: string;
          provinceCode: string;
          zip: string;
          phone: string | null;
        } | null;
        shippingLines: { edges: { node: { title: string; code: string | null } }[] };
        lineItems: {
          edges: {
            node: {
              title: string;
              vendor: string | null;
              quantity: number;
              originalUnitPriceSet: { shopMoney: { amount: string } };
            };
          }[];
        };
        metafields: { edges: { node: { namespace: string; key: string; value: string } }[] };
      };
    };

    const data = await shopifyAdminFetch<{ orders: { edges: OrderEdge[] } }>(query);
    const allOrders = data.orders.edges.map((e) => e.node);

    console.log(`Found ${allOrders.length} unfulfilled+paid orders since ${sinceISO}`);

    // 3. Filter to Correo Argentino orders only
    // Al forzar una orden puntual se acepta aunque el envío no diga "Correo":
    // pasa cuando la app no devolvió tarifa en el checkout y Shopify aplicó la
    // "tarifa de respaldo" (el envío queda como "Envío"). Se importa a domicilio.
    const forcedName = exactOrderName
      ? "#" + exactOrderName.trim().replace(/^#/, "")
      : null;
    const caOrders = allOrders.filter(
      (order) =>
        (forcedName !== null && order.name === forcedName) ||
        order.shippingLines.edges.some(
          (sl) =>
            sl.node.title.toLowerCase().includes("correo") ||
            (sl.node.code || "").toLowerCase().includes("correo")
        )
    );

    console.log(`${caOrders.length} use Correo Argentino shipping`);

    // 3b. If specific order IDs were requested, filter further
    const ordersToSync = selectedOrderIds?.length
      ? caOrders.filter((order) => selectedOrderIds.includes(order.id))
      : caOrders;

    console.log(`${ordersToSync.length} orders to process`);

    // 4. Import each one that hasn't been imported yet
    const results: SyncResult[] = [];

    // Rótulos de sucursal (VERDE/AMARILLO/ROJO) para el N° de orden visible.
    // Si falla, el mapa queda vacío y se importa igual que antes.
    const branches = await fetchOrderBranches(ordersToSync.map((o) => o.id));
    // Artículos con su tipo de producto (para elegir bolsa o caja)
    const itemsByOrder = await fetchOrderItems(ordersToSync.map((o) => o.id));
    const manualMessage = (names: string[]) =>
      `📏 Medidas manuales (${names.join(", ")}): cargá largo, ancho y alto en "Forzar sincronización".`;

    for (const order of ordersToSync) {
      // Skip ON_HOLD orders
      const fulfillmentStatus = order.displayFulfillmentStatus || "";
      if (fulfillmentStatus === "ON_HOLD") {
        results.push({ orderName: order.name, status: "skipped", reason: "Order is ON_HOLD" });
        continue;
      }

      // Check if already imported via metafield (skip if force=true)
      const financialStatus = (order as any).displayFinancialStatus || "";
      if (exactOrderNameInput && (financialStatus === "PENDING" || financialStatus === "PARTIALLY_PAID")) {
        results.push({ orderName: order.name, status: "error", reason: "Pedido pendiente de pago" });
        continue;
      }

      const alreadyImported = order.metafields.edges.some(
        (mf) => mf.node.namespace === "correo_argentino" && mf.node.key === "imported_at"
      );

      // Also check note for import marker
      const noteImported = order.note?.includes("Correo Argentino - EnvÃ­o importado");

      if (!forceReimport && (alreadyImported || noteImported)) {
        results.push({
          orderName: order.name,
          status: "skipped",
          reason: "Already imported",
        });
        continue;
      }

      let forceAppendedSuffix = "";
      if (forceReimport) {
        forceAppendedSuffix = "-RE" + Math.floor(Math.random() * 1000);
      }

      if (!order.shippingAddress) {
        results.push({
          orderName: order.name,
          status: "skipped",
          reason: "No shipping address",
        });
        continue;
      }

      try {
        // Determine delivery type and agency from shipping line
        const shippingLine = order.shippingLines.edges[0]?.node;
        const { deliveryType, agencyCode } = parseShippingLine(
          shippingLine?.title,
          shippingLine?.code
        );

        // Proveedores ROJOS: una etiqueta por proveedor ("NTF #213284") y otra
        // para nuestro depósito ("#213284 VERDE"), cada una con su peso real.
        const branchNames = branches.get(order.id)?.names ?? [];
        const parts = branchNames.some((n) => branchColor(n) === "ROJO")
          ? await fetchShipmentParts(order.id)
          : null;

        if (parts) {
          const addrS = order.shippingAddress;
          const recipientS = {
            name: addrS.phone
              ? `${addrS.firstName} ${addrS.lastName} CEL ${addrS.phone}`.trim()
              : `${addrS.firstName} ${addrS.lastName}`.trim(),
            email: order.email,
            phone: addrS.phone || "",
            address1: addrS.address1,
            address2: addrS.address2 || undefined,
            city: addrS.city,
            provinceCode: addrS.provinceCode,
            zip: addrS.zip,
          };
          const numericIdS = order.id.split("/").pop() || "";
          const baseName = order.name + orderSuffix + forceAppendedSuffix;

          // Etiquetas ya creadas antes (si una falló, se crean solo las que faltan)
          const previous = forceReimport
            ? []
            : (order.metafields.edges.find((mf) => mf.node.key === "shipment_id")?.node.value || "")
                .split(",")
                .map((v) => v.trim())
                .filter(Boolean);
          const done = [...previous];
          let allOk = true;
          let lastCreatedAt = "";

          for (const part of parts) {
            const typeById = new Map(
              (itemsByOrder.get(order.id) ?? []).map((i) => [i.lineItemId, i.productType])
            );
            const partItems = part.items.map((i) => ({ ...i, productType: typeById.get(i.lineItemId) || "" }));
            const partDims = packageDimensions(partItems) ?? manualDims;
            if (!partDims) {
              allOk = false;
              results.push({
                orderName: [part.prefix, baseName, part.label].filter(Boolean).join(" "),
                status: "error",
                reason: manualMessage(manualPackageItems(partItems)),
              });
              continue;
            }
            const shipmentData = buildShipmentRequest({
              orderName: baseName,
              orderId: numericIdS,
              recipient: recipientS,
              weightGrams: part.weightGrams,
              declaredValue: part.declaredValue,
              deliveryType,
              agencyCode,
              itemCount: part.itemCount,
              dimensions: partDims,
              orderLabel: part.label,
              orderPrefix: part.prefix,
              extOrderSuffix: part.extSuffix,
            });
            const shown = shipmentData.orderNumber || baseName;
            if (previous.includes(shipmentData.extOrderId)) {
              results.push({ orderName: shown, status: "skipped", reason: "Already imported" });
              continue;
            }
            try {
              const result = await importShipmentWithLabelFallback(shipmentData, baseName);
              done.push(shipmentData.extOrderId);
              lastCreatedAt = result.createdAt;
              results.push({
                orderName: shown,
                status: "imported",
                reason: `Imported at ${result.createdAt} (${part.weightGrams} g)`,
              });
            } catch (err) {
              allOk = false;
              results.push({
                orderName: shown,
                status: "error",
                reason: err instanceof Error ? err.message : "Unknown error",
              });
            }
          }

          try {
            if (done.length > previous.length) {
              await addOrderMetafield(numericIdS, "correo_argentino", "shipment_id", done.join(","));
            }
            if (allOk && lastCreatedAt) {
              await addOrderMetafield(numericIdS, "correo_argentino", "imported_at", lastCreatedAt);
              const notePrefixS = order.note ? `${order.note}\n` : "";
              await updateOrderNote(
                numericIdS,
                `${notePrefixS}📦 Correo Argentino - Envío importado (${lastCreatedAt}) - ${parts.length} etiquetas`
              );
            }
          } catch {
            // Non-critical
          }
          continue;
        }

        // Paquete según el contenido; si hay productos sin medida conocida y
        // no se cargaron medidas a mano, no se crea la etiqueta.
        const orderItems =
          itemsByOrder.get(order.id) ??
          order.lineItems.edges.map((li) => ({
            lineItemId: "",
            title: li.node.title,
            vendor: li.node.vendor,
            quantity: li.node.quantity,
            productType: "",
          }));
        const orderDims = packageDimensions(orderItems) ?? manualDims;
        if (!orderDims) {
          results.push({
            orderName: order.name,
            status: "error",
            reason: manualMessage(manualPackageItems(orderItems)),
          });
          continue;
        }

        // Estimate weight from item count (fallback since we don't have grams in GraphQL easily)
        const totalItems = order.lineItems.edges.reduce(
          (sum, li) => sum + li.node.quantity,
          0
        );
        const estimatedWeight = Math.max(totalItems * 400, 200); // ~400g per item (conservative avg)

        const addr = order.shippingAddress;
        const nameWithPhone = addr.phone ? `${addr.firstName} ${addr.lastName} CEL ${addr.phone}`.trim() : `${addr.firstName} ${addr.lastName}`.trim();
        const shipmentData = buildShipmentRequest({
          orderName: order.name + orderSuffix + forceAppendedSuffix,
          orderId: order.id.split("/").pop() || "",
          recipient: {
            name: nameWithPhone,
            email: order.email,
            phone: addr.phone || "",
            address1: addr.address1,
            address2: addr.address2 || undefined,
            city: addr.city,
            provinceCode: addr.provinceCode,
            zip: addr.zip,
          },
          weightGrams: estimatedWeight,
          declaredValue: parseFloat(order.totalPriceSet.shopMoney.amount),
          deliveryType,
          agencyCode,
          itemCount: totalItems,
          dimensions: orderDims,
          orderLabel: branches.get(order.id)?.label ?? null,
        });

        const result = await importShipmentWithLabelFallback(
          shipmentData,
          order.name + orderSuffix + forceAppendedSuffix
        );

        // Mark as imported in Shopify
        const numericId = order.id.split("/").pop() || "";
        try {
          await addOrderMetafield(numericId, "correo_argentino", "imported_at", result.createdAt);
          const notePrefix = order.note ? `${order.note}\n` : "";
          await updateOrderNote(
            numericId,
            `${notePrefix}ðŸ“¦ Correo Argentino - EnvÃ­o importado (${result.createdAt})`
          );
        } catch {
          // Non-critical
        }

        results.push({
          orderName: order.name,
          status: "imported",
          reason: forceAppendedSuffix 
             ? `\u26A0\uFE0F Re-generada exitosamente (ya exist\u00EDa). Nueva etiqueta: ${order.name}${orderSuffix}${forceAppendedSuffix}`
             : `Imported at ${result.createdAt}`,
        });

        console.log(`âœ… Imported ${order.name}`);
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Unknown error";
        results.push({
          orderName: order.name,
          status: "error",
          reason: msg,
        });
        console.error(`âŒ Failed to import ${order.name}: ${msg}`);
      }
    }

    return NextResponse.json({
      totalOrders: allOrders.length,
      correoArgentinaOrders: caOrders.length,
      results,
    });
  } catch (error) {
    console.error("Sync orders error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: "Sync failed", details: message }, { status: 500 });
  }
}


