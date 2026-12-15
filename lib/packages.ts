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
  CAJA_GORRA: { name: "Caja gorra", length: 20, width: 20, height: 20 },
  CAJA_GRANDE: { name: "Caja grande", length: 52, width: 41, height: 32 },
} satisfies Record<string, PackageSize>;

type Kind = "ZAPATILLA" | "ABRIGO" | "GORRA" | "LIVIANA";

/**
 * Cantidad de pares de zapatillas a partir de la cual se usa la caja grande.
 * Con menos pares, las zapatillas van en la bolsa zapas con lo que sea que
 * venga al lado (ojotas, buzos, remeras, etc.).
 */
export const PARES_PARA_CAJA_GRANDE = 2;

function normalize(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function kindOf(title: string): Kind {
  const t = normalize(title);
  // Ojotas, hojotas y sandalias NO cuentan como zapatillas: van como algo chico.
  if (/\b(h?ojotas?|sandalias?|chinelas?|pantuflas?)\b/.test(t)) return "LIVIANA";
  if (/\b(zapatillas?|borcegos?|botin(es)?|botas?|zapatos?)\b/.test(t)) return "ZAPATILLA";
  if (/\b(buzos?|camperas?|sweaters?|sacos?|chalecos?|parkas?|mochilas?)\b/.test(t)) return "ABRIGO";
  if (/\b(gorras?|gorros?|pilusos?|sombreros?|viseras?)\b/.test(t)) return "GORRA";
  return "LIVIANA"; // remera, short, bermuda, pantalón, accesorios, etc.
}

/**
 * Solo existen estos 5 paquetes; nunca se usa uno más grande de lo necesario:
 *   - Zapatillas (aunque venga cualquier otra cosa al lado) → Bolsa zapas 30×21×12
 *   - Muchos pares (PARES_PARA_CAJA_GRANDE o más)            → Caja grande 52×41×32
 *   - Gorra(s), sin zapatillas                              → Caja gorra 20×20×20
 *   - 1 o 2 prendas livianas                                → Bolsa mediana 25×20×3
 *   - 3 o más prendas, o un buzo/campera                    → Bolsa chica 27×17×4
 */
export function choosePackage(items: { title: string; quantity: number }[]): PackageSize {
  const count: Record<Kind, number> = { ZAPATILLA: 0, ABRIGO: 0, GORRA: 0, LIVIANA: 0 };
  for (const item of items) {
    const qty = Math.max(0, item.quantity || 0);
    count[kindOf(item.title || "")] += qty;
  }
  const { ZAPATILLA: shoes, ABRIGO: coats, GORRA: caps, LIVIANA: light } = count;

  if (shoes >= PARES_PARA_CAJA_GRANDE) return PACKAGES.CAJA_GRANDE;
  if (shoes > 0) return PACKAGES.BOLSA_ZAPAS;
  if (caps > 0) return PACKAGES.CAJA_GORRA;
  if (coats > 0 || light >= 3) return PACKAGES.BOLSA_CHICA;
  return PACKAGES.BOLSA_MEDIANA;
}

/** Para pasar a buildShipmentRequest como `dimensions`. */
export function packageDimensions(items: { title: string; quantity: number }[]) {
  const p = choosePackage(items);
  return { length: p.length, width: p.width, height: p.height };
}
