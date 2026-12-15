// ============================================================================
// POST /api/webhooks/orders-paid
// Shopify webhook handler for when an order is paid
// Auto-imports shipment into MiCorreo
// ============================================================================

import { NextResponse } from "next/server";
import { importShipmentWithLabelFallback, buildShipmentRequest, parseShippingLine } from "@/lib/micorreo";
import { fetchOrderBranchLabel } from "@/lib/order-branches";
import { fetchShipmentParts } from "@/lib/order-split";
import { packageDimensions, manualPackageItems } from "@/lib/packages";
import { fetchOrderItems } from "@/lib/order-items";
import {
  verifyShopifyWebhook,
  addOrderMetafield,
  updateOrderNote,
} from "@/lib/shopify-admin";
import type { ShopifyOrderWebhook } from "@/lib/micorreo-types";

export async function POST(request: Request) {
  // 1. Read raw body for HMAC verification
  const rawBody = await request.text();
  const hmacHeader = request.headers.get("x-shopify-hmac-sha256") || "";

  // 2. Verify webhook authenticity
  if (process.env.SHIPPING_WEBHOOK_SECRET) {
    const isValid = await verifyShopifyWebhook(rawBody, hmacHeader);
    if (!isValid) {
      console.error("Invalid Shopify webhook HMAC");
      return NextResponse.json({ error: "Invalid HMAC" }, { status: 401 });
    }
  }

  try {
    const order = JSON.parse(rawBody) as ShopifyOrderWebhook;

    console.log(
      `📦 Webhook received: Order ${order.name} (${order.financial_status})`
    );

    // 3. Check if the order uses Correo Argentino shipping
    const usesCorreoArgentino = order.shipping_lines?.some(
      (line) =>
        line.title.toLowerCase().includes("correo argentino") ||
        line.code?.toLowerCase().includes("correo-argentino")
    );

    if (!usesCorreoArgentino) {
      console.log(
        `Order ${order.name} does not use Correo Argentino shipping, skipping`
      );
      return NextResponse.json({
        status: "skipped",
        reason: "Not Correo Argentino shipping",
      });
    }

    // 3b. Check if the order is ON HOLD
    if (order.fulfillment_status === "on_hold" || order.fulfillment_status === "ON_HOLD" || (order as any).displayFulfillmentStatus === "ON_HOLD") {
      console.log(`Order ${order.name} is ON_HOLD, skipping webhook import`);
      return NextResponse.json({
        status: "skipped",
        reason: "Order is ON_HOLD",
      });
    }

    // 4. Check we have a shipping address
    if (!order.shipping_address) {
      console.error(`Order ${order.name} has no shipping address`);
      return NextResponse.json({
        status: "error",
        reason: "No shipping address",
      });
    }

    // 5. Calculate total weight and item count
    const totalWeightGrams = order.line_items.reduce(
      (sum, item) => sum + item.grams * item.quantity,
      0
    );
    const totalItemCount = order.line_items.reduce(
      (sum, item) => sum + item.quantity,
      0
    );

    // 6. Determine delivery type and agency code from shipping line
    const shippingLine = order.shipping_lines?.[0];
    const { deliveryType, agencyCode } = parseShippingLine(
      shippingLine?.title,
      shippingLine?.code
    );
    if (deliveryType === "S") {
      console.log(`📍 Branch pickup: agency code = ${agencyCode || "unknown"}`);
    }

    // 7. Build and import shipment(s) to MiCorreo
    const addr = order.shipping_address;
    const recipient = {
      name: `${addr.first_name} ${addr.last_name}`.trim(),
      email: order.email || order.customer?.email,
      phone: addr.phone || order.customer?.phone || "",
      address1: addr.address1,
      address2: addr.address2 || undefined,
      city: addr.city,
      provinceCode: addr.province_code,
      zip: addr.zip,
    };

    // Artículos con su tipo de producto (para elegir bolsa o caja). Si la
    // consulta falla, se usan los nombres del webhook.
    const orderGid = `gid://shopify/Order/${order.id}`;
    const typedItems =
      (await fetchOrderItems([order.id])).get(orderGid) ??
      order.line_items.map((li) => ({ lineItemId: "", title: li.title, quantity: li.quantity, productType: "" }));
    const typeById = new Map(typedItems.map((i) => [i.lineItemId, i.productType]));

    // Productos sin medida conocida (carpa, skate, etc.): no se crea sola.
    // Queda en pendientes y se crea desde "Forzar sincronización" cargando
    // largo, ancho y alto.
    const manualItems = manualPackageItems(typedItems);
    if (manualItems.length > 0) {
      console.log(`📏 ${order.name}: medidas manuales (${manualItems.join(", ")}), no se importa automáticamente`);
      return NextResponse.json({ status: "manual_dimensions", orderName: order.name, items: manualItems });
    }

    // 7a. Si el pedido tiene productos de un proveedor ROJO, va una etiqueta
    // por proveedor ("NTF #213284") y otra para nuestro depósito
    // ("#213284 VERDE"), cada una con su peso. Si no, todo sigue igual.
    const parts = await fetchShipmentParts(order.id);
    if (parts) {
      const done: string[] = [];
      const failed: string[] = [];
      let lastCreatedAt = "";
      for (const part of parts) {
        const shipmentData = buildShipmentRequest({
          orderName: order.name,
          orderId: String(order.id),
          recipient,
          weightGrams: part.weightGrams,
          declaredValue: part.declaredValue,
          deliveryType,
          agencyCode,
          itemCount: part.itemCount,
          dimensions:
            packageDimensions(
              part.items.map((i) => ({ ...i, productType: typeById.get(i.lineItemId) || "" }))
            ) ?? undefined,
          orderLabel: part.label,
          orderPrefix: part.prefix,
          extOrderSuffix: part.extSuffix,
        });
        try {
          const result = await importShipmentWithLabelFallback(shipmentData, order.name);
          done.push(shipmentData.extOrderId);
          lastCreatedAt = result.createdAt;
          console.log(`✅ Shipment imported: ${shipmentData.orderNumber} (${part.weightGrams} g)`);
        } catch (err) {
          failed.push(shipmentData.orderNumber || order.name);
          console.error(`❌ Failed to import ${shipmentData.orderNumber}:`, err);
        }
      }

      try {
        if (done.length > 0) {
          await addOrderMetafield(String(order.id), "correo_argentino", "shipment_id", done.join(","));
        }
        // Solo se marca como importado si salieron TODAS las etiquetas; si
        // falta alguna, el pedido sigue en pendientes y la sincronización
        // crea solo las que faltan.
        if (failed.length === 0) {
          await addOrderMetafield(String(order.id), "correo_argentino", "imported_at", lastCreatedAt);
          const notePrefix = order.note ? `${order.note}\n` : "";
          await updateOrderNote(
            String(order.id),
            `${notePrefix}📦 Correo Argentino - Envío importado (${lastCreatedAt}) - ${parts.length} etiquetas`
          );
        }
      } catch (shopifyError) {
        console.error("Failed to update Shopify order:", shopifyError);
      }

      return NextResponse.json({
        status: failed.length === 0 ? "success" : "partial",
        orderName: order.name,
        imported: done,
        failed,
      });
    }

    // 7b. Pedido normal: una sola etiqueta, igual que siempre.
    // Rótulo de sucursal (VERDE/AMARILLO) para el N° de orden visible.
    // Si no se puede leer, devuelve null y se importa igual que antes.
    const orderLabel = await fetchOrderBranchLabel(order.id);
    const shipmentData = buildShipmentRequest({
      orderName: order.name,
      orderId: String(order.id),
      recipient,
      weightGrams: Math.max(totalWeightGrams, 200),
      declaredValue: parseFloat(order.total_price),
      deliveryType,
      agencyCode,
      itemCount: totalItemCount,
      dimensions: packageDimensions(typedItems) ?? undefined,
      orderLabel,
    });

    console.log(`Importing shipment for order ${order.name}...`);
    const result = await importShipmentWithLabelFallback(shipmentData, order.name);
    console.log(`✅ Shipment imported: ${result.createdAt}`);

    // 8. Update Shopify order with shipment info
    try {
      const extOrderId = order.name.replace("#", "");

      await addOrderMetafield(
        String(order.id),
        "correo_argentino",
        "shipment_id",
        extOrderId
      );

      await addOrderMetafield(
        String(order.id),
        "correo_argentino",
        "imported_at",
        result.createdAt
      );

      const notePrefix = order.note ? `${order.note}\n` : "";
      await updateOrderNote(
        String(order.id),
        `${notePrefix}📦 Correo Argentino - Envío importado (${result.createdAt})`
      );
    } catch (shopifyError) {
      console.error("Failed to update Shopify order:", shopifyError);
    }

    return NextResponse.json({
      status: "success",
      orderName: order.name,
      createdAt: result.createdAt,
    });
  } catch (error) {
    console.error("Webhook processing error:", error);
    // Always return 200 to Shopify to prevent retries
    return NextResponse.json({
      status: "error",
      message: error instanceof Error ? error.message : "Unknown error",
    });
  }
}
