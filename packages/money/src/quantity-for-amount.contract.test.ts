import { describe, expect, test } from "vitest";

import cases from "@pos-saas/contracts/cases/quantity-for-amount.json" with { type: "json" };

import { quantityForAmount } from "./amount-to-quantity.js";
import { lineAmountCents } from "./line-amount.js";
import { MoneyError } from "./money-error.js";
import type { Unit } from "./unit.js";

describe("quantity for amount contract", () => {
  test.each(cases.conversions)(
    "$name",
    ({ amount_cents, unit_price_e4, unit, expected_quantity_milli, expected_line_amount_cents }) => {
      const quantity = quantityForAmount(amount_cents, unit_price_e4, unit as Unit);

      expect(quantity).toEqual({ milli: expected_quantity_milli, unit });
      expect(lineAmountCents(unit_price_e4, quantity)).toBe(expected_line_amount_cents);
      expect(expected_line_amount_cents).toBeLessThanOrEqual(amount_cents);
    },
  );

  test.each(cases.rejections)("$name", ({ amount_cents, unit_price_e4, unit, expected_error }) => {
    const convert = (): unknown => quantityForAmount(amount_cents, unit_price_e4, unit as Unit);

    expect(convert).toThrow(MoneyError);
    expect(convert).toThrow(expect.objectContaining({ code: expected_error }));
  });
});
