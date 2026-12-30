// ============================================================================
// POST /api/shipping/rates
// Shopify Carrier Service Callback
// Called by Shopify during checkout to get shipping rates
// ============================================================================

import { NextResponse } from "next/server";
import { getRates, getAgencies } from "@/lib/micorreo";
import { getFixedRates } from "@/lib/shipping-rates-table";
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

function normalizePlace(text: string): string {
  return (text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
}

/** Distancia aproximada en km entre dos coordenadas. */
function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

function agencyCoords(a: MiCorreoAgency): { lat: number; lng: number } | null {
  const lat = parseFloat(a.location?.latitude ?? "");
  const lng = parseFloat(a.location?.longitude ?? "");
  return Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0) ? { lat, lng } : null;
}

/**
 * Las N sucursales más cercanas al cliente, de la más cercana a la más lejana.
 *
 * 1. "Ancla": las sucursales de la misma localidad del cliente, o si no hay,
 *    las que tienen exactamente su código postal (o el mayor parecido).
 * 2. Primero van las del ancla (las de su mismo código postal antes); después,
 *    el resto ordenado por distancia real (coordenadas de MiCorreo) al centro
 *    del ancla.
 * Si no hay coordenadas, se ordena solo por parecido del código postal.
 */
function findClosestAgencies(
  agencies: MiCorreoAgency[],
  destinationPostalCode: string,
  count: number = 3,
  destinationCity: string = ""
): MiCorreoAgency[] {
  if (!agencies.length) return [];

  const destZip = destinationPostalCode.replace(/\D/g, "");
  const destCity = normalizePlace(destinationCity);

  const scored = agencies
    .filter((a) => a.status === "ACTIVE")
    .map((a) => {
      const agencyZip = a.location?.address?.postalCode?.replace(/\D/g, "") || "";
      let matchLen = 0;
      for (let i = 0; i < Math.min(destZip.length, agencyZip.length); i++) {
        if (destZip[i] === agencyZip[i]) matchLen++;
        else break;
      }
      const locality = normalizePlace(a.location?.address?.locality || "");
      const sameCity = destCity !== "" && (locality === destCity || normalizePlace(a.name).startsWith(destCity));
      return { agency: a, matchLen, sameCity, coords: agencyCoords(a), dist: Infinity };
    });
  if (!scored.length) return [];

  const bestMatch = Math.max(...scored.map((s) => s.matchLen));
  const anchor = scored.some((s) => s.sameCity)
    ? scored.filter((s) => s.sameCity)
    : scored.filter((s) => s.matchLen === bestMatch && bestMatch > 0);
  const anchorCoords = anchor.map((s) => s.coords).filter((c): c is { lat: number; lng: number } => !!c);

  if (anchorCoords.length > 0) {
    const center = {
      lat: anchorCoords.reduce((t, c) => t + c.lat, 0) / anchorCoords.length,
      lng: anchorCoords.reduce((t, c) => t + c.lng, 0) / anchorCoords.length,
    };
    for (const s of scored) s.dist = s.coords ? distanceKm(center, s.coords) : Infinity;
    const inAnchor = new Set(anchor);
    scored.sort((x, y) => {
      const ax = inAnchor.has(x);
      const ay = inAnchor.has(y);
      if (ax !== ay) return ax ? -1 : 1;
      // Dentro de la misma localidad, primero las de su mismo código postal
      if (ax && ay && x.matchLen !== y.matchLen) return y.matchLen - x.matchLen;
      return x.dist - y.dist;
    });
  } else {
    scored.sort((x, y) => Number(y.sameCity) - Number(x.sameCity) || y.matchLen - x.matchLen);
  }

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
              closestAgencies = findClosestAgencies(
                allAgencies,
                destination.postal_code,
                3,
                destination.city || ""
              );
            } else {
              console.warn(
                `[Rates] Provincia no reconocida: "${destination.province}" (CP ${destination.postal_code}); sin retiro en sucursal`
              );
            }
          } catch (err) {
            console.warn("[Rates] Failed to fetch agencies for branch info:", err);
          }
        }

        // Build Shopify rates — Clásico only (no Express)
        for (const rate of miCorreoRates) {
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
            // Shopify ordena las opciones por precio y, si empatan, por nombre
            // (así Carcarañá quedaba antes que Roldán). Se suma 1 centavo por
            // puesto para que la más cercana salga primera y preseleccionada.
            for (const [index, agency] of closestAgencies.entries()) {
              rates.push({
                service_name: agencyLabel(agency),
                service_code: `correo-argentino-sucursal-${agency.code}`,
                total_price: priceInCents + index,
                currency: currency || "ARS",
                description: timeDesc,
              });
            }
          }
          // Si no se encontraron sucursales cercanas, no se ofrece retiro en
          // sucursal: un retiro sin sucursal elegida no se puede despachar.
          // Queda solo el envío a domicilio.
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
