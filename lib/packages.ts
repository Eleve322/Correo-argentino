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
  CAJA_TRES_PARES: { name: "Caja tres pares", length: 40, width: 23, height: 25 },
  CAJA_CUATRO_PARES: { name: "Caja cuatro pares", length: 50, width: 40, height: 20 },
  CAJA_GORRA: { name: "Caja gorra", length: 20, width: 20, height: 20 },
  CAJA_GRANDE: { name: "Caja grande", length: 52, width: 41, height: 32 },
} satisfies Record<string, PackageSize>;

export interface PackageItem {
  title: string;
  quantity: number;
  /** Tipo de producto en Shopify (más confiable que el nombre) */
  productType?: string;
  /** Marca/proveedor del producto (para reconocer Timberland) */
  vendor?: string | null;
}

type Kind = "MANUAL" | "MINI" | "ABULTADO" | "ZAPATILLA" | "ABRIGO" | "GORRA" | "LIVIANA";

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
    // Accesorios chicos: no ocupan lugar, no cambian el paquete.
    if (/\b(rinoneras?|billeteras?|medias|soquetes?|llaveros?|cinturon(es)?|cordones|parches?|arandelas?|rulemanes|removedor(es)?|stickers?|calcos?|pins?|cuellos? termicos?|accesorios?)\b/.test(t)) return "MINI";
    // Ojotas, hojotas y sandalias NO cuentan como zapatillas: van como algo chico.
    if (/\b(h?ojotas?|sandalias?|chinelas?|pantuflas?)\b/.test(t)) return "LIVIANA";
    if (/\b(zapatillas?|borcegos?|botin(es)?|botas?|zapatos?|mocasin(es)?|calzado)\b/.test(t)) return "ZAPATILLA";
    if (/\b(neoprene|neopreno|parkas?)\b|\b(camperas?|pantalon(es)?)( de)? (nieve|snow)\b/.test(t)) return "ABULTADO";
    if (/\b(buzos?|camperas?|sweaters?|sacos?|chalecos?|mochilas?|hoodie|anorak|rompevientos?|chaquetas?|sudaderas?|camisaco|ponchos?)\b/.test(t)) return "ABRIGO";
    if (/\b(gorras?|gorros?|pilusos?|sombreros?|viseras?)\b/.test(t)) return "GORRA";
    // Bolsos y termos: como algo chico (bolsa mediana)
    if (/\b(bolsos?|morral(es)?|luncheras?|termos?|botellas?|vasos?)\b/.test(t)) return "LIVIANA";
  }
  return "LIVIANA"; // remera, short, bermuda, pantalón, etc.
}

/** Nombres de los artículos que no tienen medida conocida (carpa, skate...). */
export function manualPackageItems(items: PackageItem[]): string[] {
  return items.filter((i) => (i.quantity || 0) > 0 && kindOf(i) === "MANUAL").map((i) => i.title);
}

/**
 * Nunca se usa un paquete más grande de lo necesario. Los accesorios chicos
 * (riñonera, billetera, medias, llavero...) no cambian el paquete.
 * Devuelve null si hay un producto sin medida conocida (carpa, skate, etc.):
 * esa etiqueta no se crea sola, hay que cargar las medidas a mano.
 *   - 1 par de zapatillas, con lo que venga al lado     → Bolsa zapas 30×21×12
 *   - 2 pares (salvo dos Timberland)                    → Caja dos pares 30×23×25
 *   - 3 pares (salvo dos o más Timberland)              → Caja tres pares 40×23×25
 *   - 4 pares, o dos o más Timberland                   → Caja cuatro pares 50×40×20
 *   - 5 pares o más                                     → Caja grande 52×41×32
 *   - Neoprene, ropa de nieve, parka                    → Bolsa zapas 30×21×12
 *   - Gorra(s), sin zapatillas                          → Caja gorra 20×20×20
 *   - 3 o más prendas, o un buzo/campera/mochila        → Bolsa chica 27×17×4
 *   - 1 o 2 prendas, bolsos, termos o solo accesorios   → Bolsa mediana 25×20×3
 */
export function choosePackage(items: PackageItem[]): PackageSize | null {
  const count: Record<Kind, number> = { MANUAL: 0, MINI: 0, ABULTADO: 0, ZAPATILLA: 0, ABRIGO: 0, GORRA: 0, LIVIANA: 0 };
  let timberlandPairs = 0;
  for (const item of items) {
    const qty = Math.max(0, item.quantity || 0);
    const kind = kindOf(item);
    count[kind] += qty;
    if (kind === "ZAPATILLA" && /\btimberland\b/i.test(`${item.title} ${item.vendor ?? ""}`)) {
      timberlandPairs += qty;
    }
  }
  const { MANUAL: manual, ABULTADO: bulky, ZAPATILLA: shoes, ABRIGO: coats, GORRA: caps, LIVIANA: light } = count;

  if (manual > 0) return null;
  if (shoes >= 5) return PACKAGES.CAJA_GRANDE;
  if (shoes >= 4) return PACKAGES.CAJA_CUATRO_PARES;
  if (shoes === 3) return timberlandPairs >= 2 ? PACKAGES.CAJA_CUATRO_PARES : PACKAGES.CAJA_TRES_PARES;
  if (shoes === 2) return timberlandPairs >= 2 ? PACKAGES.CAJA_CUATRO_PARES : PACKAGES.CAJA_DOS_PARES;
  if (shoes === 1 || bulky > 0) return PACKAGES.BOLSA_ZAPAS;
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
