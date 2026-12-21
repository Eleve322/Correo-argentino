// ============================================================================
// Elección del paquete (bolsa o caja) según lo que trae la etiqueta
//
// Medidas reales de los paquetes del depósito (cm). Correo cobra por el
// tamaño cuando es mayor que el peso, así que se usa el paquete más chico
// que corresponde según el tipo de producto (se reconoce por el nombre).
// ============================================================================

export interface PackageSize {
  name: string;
  length: number;
  width: number;
  height: number;
}

export const PACKAGES = {
  BOLSA_MEDIANA: { name: "Bolsa mediana", length: 25, width: 20, height: 3 },
  BOLSA_CHICA: { name: "Bolsa chica", length: 27, width: 17, height: 4 },
  BOLSA_ZAPAS: { name: "Bolsa zapas", length: 30, width: 21, height: 12 },
  CAJA_DOS_PARES: { name: "Caja dos pares", length: 30, width: 23, height: 25 },
  CAJA_GORRA: { name: "Caja gorra", length: 20, width: 20, height: 20 },
  CAJA_GRANDE: { name: "Caja grande", length: 52, width: 41, height: 32 },
} satisfies Record<string, PackageSize>;

type Kind = "ZAPATILLA" | "ABRIGO" | "GORRA" | "LIVIANA";

export interface PackageItem {
  title: string;
  quantity: number;
  vendor?: string | null;
}

function normalize(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function kindOf(title: string): Kind {
  const t = normalize(title);
  if (/\b(zapatillas?|borcegos?|botin(es)?|botas?|ojotas?|sandalias?|zapatos?)\b/.test(t)) return "ZAPATILLA";
  if (/\b(buzos?|camperas?|sweaters?|sacos?|chalecos?|parkas?|mochilas?)\b/.test(t)) return "ABRIGO";
  if (/\b(gorras?|gorros?|pilusos?|sombreros?|viseras?)\b/.test(t)) return "GORRA";
  return "LIVIANA"; // remera, short, bermuda, pantalón, accesorios, etc.
}

/**
 * Tabla acordada:
 *   - Solo gorra(s)                                   → Caja gorra 20×20×20
 *   - 1 o 2 prendas livianas                          → Bolsa mediana 25×20×3
 *   - 3 o más prendas, o un buzo/campera              → Bolsa chica 27×17×4
 *   - 1 par de zapatillas (solo o con algo chico)     → Bolsa zapas 30×21×12
 *   - Solo 2 pares, salvo que ambos sean Timberland   → Caja dos pares 30×23×25
 *   - 2 Timberland, 2 pares con extras, 3+ o volumen  → Caja grande 52×41×32
 */
export function choosePackage(items: PackageItem[]): PackageSize {
  const count: Record<Kind, number> = { ZAPATILLA: 0, ABRIGO: 0, GORRA: 0, LIVIANA: 0 };
  let timberlandPairs = 0;
  for (const item of items) {
    const qty = Math.max(0, item.quantity || 0);
    const kind = kindOf(item.title || "");
    count[kind] += qty;
    if (kind === "ZAPATILLA" && /\btimberland\b/i.test(`${item.title} ${item.vendor ?? ""}`)) {
      timberlandPairs += qty;
    }
  }
  const { ZAPATILLA: shoes, ABRIGO: coats, GORRA: caps, LIVIANA: light } = count;

  if (shoes === 2 && timberlandPairs < 2 && coats + caps + light === 0) {
    return PACKAGES.CAJA_DOS_PARES;
  }
  if (shoes >= 2) return PACKAGES.CAJA_GRANDE;
  if (shoes === 1) {
    // "Algo chico" = como mucho una prenda liviana
    return coats === 0 && caps === 0 && light <= 1 ? PACKAGES.BOLSA_ZAPAS : PACKAGES.CAJA_GRANDE;
  }

  if (caps > 0) {
    if (coats === 0 && light === 0 && caps <= 3) return PACKAGES.CAJA_GORRA;
    if (coats === 0 && light <= 1 && caps <= 2) return PACKAGES.CAJA_GORRA;
    return PACKAGES.CAJA_GRANDE;
  }

  // Solo ropa: un buzo/campera ocupa como tres prendas livianas
  const volume = light + coats * 3;
  if (volume > 8) return PACKAGES.CAJA_GRANDE;
  if (coats > 0 || light >= 3) return PACKAGES.BOLSA_CHICA;
  return PACKAGES.BOLSA_MEDIANA;
}

/** Para pasar a buildShipmentRequest como `dimensions`. */
export function packageDimensions(items: PackageItem[]) {
  const p = choosePackage(items);
  return { length: p.length, width: p.width, height: p.height };
}
