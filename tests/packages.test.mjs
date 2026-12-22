import assert from "node:assert/strict";
import test from "node:test";
import packages from "../lib/packages.ts";
const { packageDimensions } = packages;

const item = (title, quantity = 1, vendor) => ({ title, quantity, vendor });
const twoPairs = { length: 30, width: 23, height: 25 };
const large = { length: 52, width: 41, height: 32 };
const single = { length: 30, width: 21, height: 12 };
const sneaker = item("Zapatillas Converse");
const boot = item("Borcegos Timberland");

for (const [name, items, expected] of [
  ["dos pares de una línea", [item("Zapatillas Converse", 2)], twoPairs],
  ["dos pares de distintas marcas", [sneaker, item("Zapatillas Reef")], twoPairs],
  ["un Timberland y otro par", [boot, sneaker], twoPairs],
  ["dos Timberland de una línea", [item("Botas TIMBERLAND", 2)], large],
  ["dos Timberland por título y proveedor", [boot, item("Zapatillas de cuero", 1, "Timberland")], large],
  ["tres pares", [item("Zapatillas Reebok", 3)], large],
  ["dos pares con abrigo", [sneaker, sneaker, item("Buzo")], large],
  ["un par con una prenda", [sneaker, item("Remera Timberland")], single],
  ["un par con otro sin unidades", [boot, item("Botas Timberland", 0)], single],
  ["solo ropa", [item("Remera", 2)], { length: 25, width: 20, height: 3 }],
]) {
  test(name, () => assert.deepEqual(packageDimensions(items), expected));
}
