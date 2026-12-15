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

export interface PackageItem {
  title: string;
  quantity: number;
  /** Tipo de producto en Shopify (más confiable que el nombre) */
  productType?: string;
}

type Kind = "MANUAL" | "ABULTADO" | "ZAPATILLA" | "ABRIGO" | "GORRA" | "LIVIANA";

/**
 * Cantidad de pares de zapatillas a partir de la cual se usa la caja grande.
 * Con menos pares, las zapatillas van en la bolsa zapas con lo que sea que
 * venga al lado (ojotas, buzos, remeras, etc.).
 */
export const PARES_PARA_CAJA_GRANDE = 4;

function normalize(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function kindOf(item: PackageItem): Kind {
  // Primero el tipo de producto de Shopify; si no dice nada, el nombre.
  for (const text of [item.productType || "", item.title || ""]) {
    const t = normalize(text);
    if (!t.trim()) continue;
    // Sin medida conocida: la etiqueta se crea a mano, cargando las medidas.
    if (/\b(carpas?|bolsas? de dormir|aislantes?|baston(es)?|skates? completos?|rollers?|cascos?)\b/.test(t)) return "MANUAL";
    // Ojotas, hojotas y sandalias NO cuentan como zapatillas: van como algo chico.
    if (/\b(h?ojotas?|sandalias?|chinelas?|pantuflas?)\b/.test(t)) return "LIVIANA";
    if (/\b(zapatillas?|borcegos?|botin(es)?|botas?|zapatos?|mocasin(es)?|calzado)\b/.test(t)) return "ZAPATILLA";
    if (/\b(neoprene|neopreno|parkas?)\b|\b(camperas?|pantalon(es)?)( de)? (nieve|snow)\b/.test(t)) return "ABULTADO";
    if (/\b(buzos?|camperas?|sweaters?|sacos?|chalecos?|mochilas?|hoodie|anorak|rompevientos?|chaquetas?|sudaderas?|camisaco|ponchos?)\b/.test(t)) return "ABRIGO";
    if (/\b(gorras?|gorros?|pilusos?|sombreros?|viseras?)\b/.test(t)) return "GORRA";
    // Bolsos y termos: como algo chico (bolsa mediana)
    if (/\b(bolsos?|morral(es)?|luncheras?|termos?|botellas?|vasos?)\b/.test(t)) return "LIVIANA";
  }
  return "LIVIANA"; // remera, short, bermuda, pantalón, accesorios, etc.
}

/** Nombres de los artículos que no tienen medida conocida (carpa, skate...). */
export function manualPackageItems(items: PackageItem[]): string[] {
  return items.filter((i) => (i.quantity || 0) > 0 && kindOf(i) === "MANUAL").map((i) => i.title);
}

/**
 * Solo existen estos 5 paquetes; nunca se usa uno más grande de lo necesario.
 * Devuelve null si hay un producto sin medida conocida (carpa, skate, etc.):
 * esa etiqueta no se crea sola, hay que cargar las medidas a mano.
 *   - Zapatillas (aunque venga cualquier otra cosa al lado) → Bolsa zapas 30×21×12
 *   - Muchos pares (PARES_PARA_CAJA_GRANDE o más)            → Caja grande 52×41×32
 *   - Neoprene, ropa de nieve, parka                        → Bolsa zapas 30×21×12
 *   - Gorra(s), sin zapatillas                              → Caja gorra 20×20×20
 *   - 1 o 2 prendas livianas (o bolsos, termos)             → Bolsa mediana 25×20×3
 *   - 3 o más prendas, o un buzo/campera/mochila            → Bolsa chica 27×17×4
 */
export function choosePackage(items: PackageItem[]): PackageSize | null {
  const count: Record<Kind, number> = { MANUAL: 0, ABULTADO: 0, ZAPATILLA: 0, ABRIGO: 0, GORRA: 0, LIVIANA: 0 };
  for (const item of items) {
    const qty = Math.max(0, item.quantity || 0);
    count[kindOf(item)] += qty;
  }
  const { MANUAL: manual, ABULTADO: bulky, ZAPATILLA: shoes, ABRIGO: coats, GORRA: caps, LIVIANA: light } = count;

  if (manual > 0) return null;
  if (shoes >= PARES_PARA_CAJA_GRANDE) return PACKAGES.CAJA_GRANDE;
  if (shoes > 0 || bulky > 0) return PACKAGES.BOLSA_ZAPAS;
  if (caps > 0) return PACKAGES.CAJA_GORRA;
  if (coats > 0 || light >= 3) return PACKAGES.BOLSA_CHICA;
  return PACKAGES.BOLSA_MEDIANA;
}

/**
 * Para pasar a buildShipmentRequest como `dimensions`. Devuelve null si hay
 * que cargar las medidas a mano.
 */
export function packageDimensions(items: PackageItem[]) {
  const p = choosePackage(items);
  return p ? { length: p.length, width: p.width, height: p.height } : null;
}

export interface ManualDimensions {
  length: number;
  width: number;
  height: number;
}

/** Valida medidas cargadas a mano (cm). Devuelve null si no son válidas. */
export function parseManualDimensions(input: unknown): ManualDimensions | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" ? v : parseFloat(String(v ?? "")));
  const d = { length: n(o.length), width: n(o.width), height: n(o.height) };
  const ok = [d.length, d.width, d.height].every((v) => Number.isFinite(v) && v > 0 && v <= 300);
  return ok ? { length: Math.round(d.length), width: Math.round(d.width), height: Math.round(d.height) } : null;
}
