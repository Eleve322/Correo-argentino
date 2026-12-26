import assert from "node:assert/strict";
import test from "node:test";
import { packageDimensions } from "../lib/packages.ts";

const item = (title, quantity = 1, vendor, productType) => ({ title, quantity, vendor, productType });
const medium = { length: 25, width: 20, height: 3 };
const small = { length: 27, width: 17, height: 4 };
const single = { length: 30, width: 21, height: 12 };
const twoPairs = { length: 30, width: 23, height: 25 };
const threePairs = { length: 40, width: 23, height: 25 };
const fourPairs = { length: 50, width: 40, height: 20 };
const large = { length: 52, width: 41, height: 32 };
const cap = { length: 20, width: 20, height: 20 };
const sneaker = item("Zapatillas Converse");
const boot = item("Borcegos Timberland");

for (const [name, items, expected] of [
  // Pedidos reales
  [
    "#214793: dos pares + riñonera",
    [
      item("Zapatillas Le Coq Sportif Veloce Soft Negro Amarillo Spruce", 1, null, ""),
      item("Riñonera Camping Alpine Skate Negro", 1, null, "Riñonera"),
      item("Zapatillas Converse Day One Classic Gris", 1, null, "Zapatillas"),
    ],
    twoPairs,
  ],
  [
    "#214757: un par + remera + riñonera",
    [
      item("Remera Converse Nova Tee Gender Free Negro", 1, null, "Remera"),
      item("Riñonera Camping Alpine Skate Negro", 1, null, "Riñonera"),
      item("Zapatillas Converse Omni Trainer Ox Negro", 1, null, "Zapatillas"),
    ],
    single,
  ],
  [
    "#214739: cuatro pares",
    [
      item("Zapatillas Fila Racer Energized Beige Blanco", 1, null, "Zapatillas"),
      item("Zapatillas Reebok Royal Bb4500 Hi2 Gris", 1, null, "Zapatillas"),
      item("Zapatillas Le Coq Sportif R850 Beige Azul Celeste", 1, null, "Zapatillas"),
      item("Zapatillas Fila Disruptor II Premium Blanco", 1, null, "Zapatillas"),
    ],
    fourPairs,
  ],
  // Zapatillas
  ["un par solo", [sneaker], single],
  ["un par con hojotas", [sneaker, item("Hojotas Reef Fanning", 1, null, "Ojotas")], single],
  ["un par con dos buzos", [sneaker, item("Buzo Kappa", 2)], single],
  ["un par con una prenda", [sneaker, item("Remera Timberland")], single],
  ["un par con otro sin unidades", [boot, item("Botas Timberland", 0)], single],
  ["dos pares de una línea", [item("Zapatillas Converse", 2)], twoPairs],
  ["dos pares de distintas marcas", [sneaker, item("Zapatillas Reef")], twoPairs],
  ["un Timberland y otro par", [boot, sneaker], twoPairs],
  ["dos pares con abrigo", [sneaker, sneaker, item("Buzo")], twoPairs],
  ["dos Timberland de una línea", [item("Botas TIMBERLAND", 2)], fourPairs],
  ["dos Timberland por título y proveedor", [boot, item("Zapatillas de cuero", 1, "Timberland")], fourPairs],
  ["tres pares", [item("Zapatillas Reebok", 3)], threePairs],
  ["tres Converse distintas + medias", [item("Zapatillas Converse Chuck"), item("Zapatillas Converse Run Star"), item("Zapatillas Converse One Star"), item("Medias")], threePairs],
  ["tres pares con dos Timberland", [item("Botas Timberland", 2), sneaker], fourPairs],
  ["cuatro pares", [item("Zapatillas Converse", 4)], fourPairs],
  ["cinco pares", [item("Zapatillas Reebok", 5)], large],
  // Accesorios chicos no cambian el paquete
  ["dos remeras + medias + billetera", [item("Remera", 2), item("Medias Pack x3"), item("Billetera Vans")], medium],
  ["solo riñonera", [item("Riñonera Camping Alpine Skate Negro", 1, null, "Riñonera")], medium],
  // Ropa y otros
  ["solo ropa", [item("Remera", 2)], medium],
  ["tres remeras", [item("Remera Thrasher", 3)], small],
  ["un buzo", [item("Buzo Canguro", 1, null, "Indumentaria")], small],
  ["gorra con bermuda", [item("Gorra Vans"), item("Bermuda NTF")], cap],
  ["termo", [item("Termo Bala 1L", 1, null, "Termo Bala")], medium],
  ["traje de neoprene", [item("Traje de Neoprene 4/3", 1, null, "Traje de Neoprene")], single],
  // Sin medida conocida → se cargan a mano
  ["carpa", [item("Carpa Iglu 4p", 1, null, "Carpa")], null],
  ["zapatilla + skate completo", [sneaker, item("Skate Completo 8.0", 1, null, "Skates Completos")], null],
]) {
  test(name, () => assert.deepEqual(packageDimensions(items), expected));
}
