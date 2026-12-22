// ============================================================================
// POST /api/shipping/rates
// Shopify Carrier Service Callback
// Called by Shopify during checkout to get shipping rates
// ============================================================================

import { NextResponse } from "next/server";
import { getRates, getAgencies } from "@/lib/micorreo";
import { getFixedRates, withFallbackMinimum } from "@/lib/shipping-rates-table";
import type {
  ShopifyCarrierRequest,
  ShopifyCarrierResponse,
  MiCorreoAgency,
} from "@/lib/micorreo-types";

// Map Shopify province names → MiCorreo province codes
const PROVINCE_CODE_MAP: Record<string, string> = {
  "buenos aires": "B",
  "capital federal": "C",
  "ciudad autonoma de buenos aires": "C",
  "ciudad autónoma de buenos aires": "C",
  caba: "C",
  catamarca: "K",
  chaco: "H",
  chubut: "U",
  cordoba: "X",
  córdoba: "X",
  corrientes: "W",
  "entre rios": "E",
  "entre ríos": "E",
  formosa: "P",
  jujuy: "Y",
  "la pampa": "L",
  "la rioja": "F",
  mendoza: "M",
  misiones: "N",
  neuquen: "Q",
  neuquén: "Q",
  "rio negro": "R",
  "río negro": "R",
  salta: "A",
  "san juan": "J",
  "san luis": "D",
  "santa cruz": "Z",
  "santa fe": "S",
  "santiago del estero": "G",
  "tierra del fuego": "V",
  tucuman: "T",
  tucumán: "T",
};

function getProvinceCode(province: string): string | null {
  if (!province) return null;
  // If it's already a single letter code
  if (province.length <= 2) return province.toUpperCase();
  return PROVINCE_CODE_MAP[province.toLowerCase().trim()] || null;
}

/**
 * Find the N closest agencies to a given postal code.
 * Strategy: score each by postal code prefix match length, sort descending.
 */
function findClosestAgencies(
  agencies: MiCorreoAgency[],
  destinationPostalCode: string,
  count: number = 3
): MiCorreoAgency[] {
  if (!agencies.length) return [];

  const destZip = destinationPostalCode.replace(/\D/g, "");

  // Score each agency by how many leading digits match
  const scored = agencies
    .filter((a) => a.status === "ACTIVE" && a.code?.trim() && a.name?.trim())
    .map((a) => {
      const agencyZip = a.location?.address?.postalCode?.replace(/\D/g, "") || "";
      let matchLen = 0;
      for (let i = 0; i < Math.min(destZip.length, agencyZip.length); i++) {
        if (destZip[i] === agencyZip[i]) matchLen++;
        else break;
      }
      return { agency: a, matchLen };
    })
    .sort((a, b) => b.matchLen - a.matchLen);

  return scored.slice(0, count).map((s) => s.agency);
}

function titleCase(text: string): string {
  return text.toLowerCase().replace(/\p{L}+/gu, (word, offset) => {
    if (offset > 0 && ["de", "del", "la", "las", "los", "el", "y"].includes(word)) {
      return word;
    }
    return word.charAt(0).toUpperCase() + word.slice(1);
  });
}

/** "SUCURSAL CORREO ARGENTINO - <nombre> - <dirección>" */
function agencyLabel(agency: MiCorreoAgency): string {
  const street = agency.location?.address?.streetName?.trim() || "";
  const number = agency.location?.address?.streetNumber?.trim() || "";
  const address = titleCase(`${street} ${number}`.trim());
  // Evita "SUCURSAL CORREO ARGENTINO - Sucursal X": se saca un "Sucursal" inicial.
  const name = titleCase((agency.name || "").trim().replace(/^sucursal\s+/i, ""));
  return ["SUCURSAL CORREO ARGENTINO", name, address].filter(Boolean).join(" - ");
}

/**
 * Estimate package dimensions optimized for minimal volumetric weight.
 * Uses average weight per item to distinguish product types:
 *   - Clothing/accessories (≤400g/item): flat, max 5cm height
 *   - Shoes (400-900g/item): box, max 10cm height
 *   - Heavy items (>900g/item): larger box
 *
 * RULES:
 *   - Clothing height NEVER exceeds 5cm (remeras dobladas = ~1cm each)
 *   - Shoes height max 10cm for 1 pair
 *   - Always minimize dimensions to reduce volumetric weight charges
 */
function estimatePackageDimensions(
  weightGrams: number,
  itemCount: number
): { height: number; width: number; length: number } {
  const avgWeightPerItem = itemCount > 0 ? weightGrams / itemCount : weightGrams;

  // === CLOTHING / ACCESSORIES (≤400g per item) ===
  // T-shirts, socks, boxers, caps, etc. — flat items
  if (avgWeightPerItem <= 400) {
    // Socks/small accessories
    if (weightGrams <= 200) {
      return { height: 3, width: 15, length: 20 };
    }
    // Cap / single accessory
    if (weightGrams <= 500 && itemCount <= 1) {
      return { height: 5, width: 20, length: 20 };
    }
    // 1-2 clothing items
    if (itemCount <= 2) {
      return { height: 4, width: 25, length: 30 };
    }
    // 3+ clothing items — still max 5cm height
    return { height: 5, width: 25, length: 35 };
  }

  // === SHOES (400-900g per item) ===
  if (avgWeightPerItem <= 900) {
    // 1 pair of shoes
    if (itemCount <= 1) {
      return { height: 10, width: 22, length: 33 };
    }
    // 2 pairs — side by side, not stacked
    if (itemCount <= 2) {
      return { height: 10, width: 30, length: 33 };
    }
    // 3+ pairs
    return { height: 15, width: 30, length: 35 };
  }

  // === HEAVY ITEMS (boots, >900g per item) ===
  if (itemCount <= 1) {
    return { height: 13, width: 25, length: 35 };
  }
  return { height: 18, width: 30, length: 38 };
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as ShopifyCarrierRequest;
    const { destination, items, currency } = body.rate;

    // Calculate total weight in grams
    const totalWeightGrams = items.reduce(
      (sum, item) => sum + item.grams * item.quantity,
      0
    );
    const totalQuantity = items.reduce((sum, item) => sum + item.quantity, 0);

    // Use a minimum weight if products don't have weight set
    const effectiveWeight = Math.max(totalWeightGrams, 200);

    // Estimate package dimensions based on weight and quantity
    // Shoe box ~35x22x13cm (~1kg), accessories ~20x15x5cm (~200g)
    const estimatedDimensions = estimatePackageDimensions(effectiveWeight, totalQuantity);

    let rates: ShopifyCarrierResponse["rates"] = [];

    // Try MiCorreo API for dynamic rates
    const hasMiCorreoConfig =
      process.env.MICORREO_API_URL &&
      process.env.MICORREO_USER &&
      process.env.MICORREO_PASSWORD &&
      process.env.MICORREO_CUSTOMER_ID;

    if (hasMiCorreoConfig) {
      try {
        const miCorreoRates = await getRates({
          postalCodeOrigin: process.env.SENDER_ZIPCODE || "",
          postalCodeDestination: destination.postal_code,
          dimensions: {
            weight: effectiveWeight,
            ...estimatedDimensions,
          },
        });

        // Look up the 3 closest agencies for branch pickup rates
        let closestAgencies: MiCorreoAgency[] = [];
        const hasBranchRates = miCorreoRates.some((r) => r.deliveredType === "S");

        if (hasBranchRates) {
          try {
            const provinceCode = getProvinceCode(destination.province || "");
            if (provinceCode) {
              const allAgencies = await getAgencies(provinceCode);
              closestAgencies = findClosestAgencies(allAgencies, destination.postal_code, 3);
            }
          } catch (err) {
            console.warn("[Rates] Failed to fetch agencies for branch info:", err);
          }
        }

        // Build Shopify rates — Clásico only (no Express)
        for (const rate of miCorreoRates) {
          if (!Number.isFinite(rate.price) || rate.price < 0) continue;
          const isExpress = rate.productName?.toLowerCase().includes("expres");

          // Skip Express rates
          if (isExpress) continue;

          const isHomeDelivery = rate.deliveredType === "D";
          const timeDesc = `${rate.deliveryTimeMin}-${rate.deliveryTimeMax} días hábiles`;
          const priceInCents = Math.round(rate.price * 100);

          if (isHomeDelivery) {
            // Home delivery: single rate
            rates.push({
              service_name: `ENVÍO A DOMICILIO — Correo Argentino`,
              service_code: `correo-argentino-domicilio`,
              total_price: priceInCents,
              currency: currency || "ARS",
              description: timeDesc,
            });
          } else if (closestAgencies.length > 0) {
            // Branch pickup: one rate per closest agency
            for (const agency of closestAgencies) {
              rates.push({
                service_name: agencyLabel(agency),
                service_code: `correo-argentino-sucursal-${agency.code}`,
                total_price: priceInCents,
                currency: currency || "ARS",
                description: timeDesc,
              });
            }
          } else {
            // No agencies found: keep pickup explicit and apply the fallback minimum.
            rates.push({
              service_name: `SUCURSAL CORREO ARGENTINO`,
              service_code: `correo-argentino-sucursal`,
              total_price: Math.round(withFallbackMinimum(rate.price) * 100),
              currency: currency || "ARS",
              description: `Sucursal a confirmar · ${timeDesc}`,
            });
          }
        }
      } catch (error) {
        console.error(
          "MiCorreo API failed, falling back to fixed rates:",
          error
        );
      }
    }

    // Fallback to fixed rate table
    if (rates.length === 0) {
      const fixedRates = getFixedRates(
        destination.postal_code,
        effectiveWeight
      );

      rates = fixedRates.map((rate) => ({
        service_name: rate.service,
        service_code: rate.serviceCode,
        total_price: Math.round(rate.price * 100), // Shopify needs cents
        currency: currency || "ARS",
        description: rate.deliveryDays,
      }));
    }

    return NextResponse.json({ rates });
  } catch (error) {
    console.error("Shipping rates error:", error);
    // Return empty rates on error — Shopify will show other shipping methods
    return NextResponse.json({ rates: [] });
  }
}
