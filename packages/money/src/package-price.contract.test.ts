import { describe, expect, test } from "vitest";

import cases from "@pos-saas/contracts/cases/package-price.json" with { type: "json" };

import { lineAmountCents } from "./line-amount.js";
import { MoneyError } from "./money-error.js";
import { packageUnitPriceE4 } from "./package-price.js";
import type { Unit } from "./unit.js";

describe("package price contract", () => {
  test.each(cases.prices)(
    "$name",
    ({ package_price_cents, units_milli, unit, expected_unit_price_e4, expected_package_amount_cents }) => {
      const units = { milli: units_milli, unit: unit as Unit };

      expect(packageUnitPriceE4(package_price_cents, units)).toBe(expected_unit_price_e4);
      expect(lineAmountCents(expected_unit_price_e4, units)).toBe(expected_package_amount_cents);
    },
  );

  test.each(cases.rejections)("$name", ({ package_price_cents, units_milli, unit, expected_error }) => {
    const price = (): unknown => packageUnitPriceE4(package_price_cents, { milli: units_milli, unit: unit as Unit });

    expect(price).toThrow(MoneyError);
    expect(price).toThrow(expect.objectContaining({ code: expected_error }));
  });
});
