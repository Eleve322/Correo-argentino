import test from "node:test";
import assert from "node:assert/strict";
import ratesTable from "../lib/shipping-rates-table.ts";
const { getFixedRates, withFallbackMinimum } = ratesTable;

test("fallback minimum preserves higher quotes", () => {
  assert.equal(withFallbackMinimum(3036), 9000);
  assert.equal(withFallbackMinimum(9000), 9000);
  assert.equal(withFallbackMinimum(12500), 12500);
});

test("fixed home and branch rates never fall below the minimum", () => {
  for (const postalCode of ["1014", "1525", "5000", "9000", "unknown"]) {
    for (const weight of [200, 910, 1800, 5000, 20000]) {
      const rates = getFixedRates(postalCode, weight);
      assert.equal(rates.length, 2);
      assert.ok(rates.every((rate) => rate.price >= 9000));
      assert.equal(rates[1].serviceCode, "correo-argentino-sucursal");
    }
  }
});

test("fixed rates can exceed the minimum for larger shipments", () => {
  const rates = getFixedRates("9000", 20000);
  assert.ok(rates.every((rate) => rate.price > 9000));
});
