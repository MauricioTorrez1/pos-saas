import { describe, expect, test } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";

import amountSumCases from "../cases/amount-sum.json" with { type: "json" };
import businessSetupCases from "../cases/business-setup.json" with { type: "json" };
import couponDefinitionCases from "../cases/coupon-definition.json" with { type: "json" };
import lineAmountCases from "../cases/line-amount.json" with { type: "json" };
import lineTaxCases from "../cases/line-tax.json" with { type: "json" };
import packagePriceCases from "../cases/package-price.json" with { type: "json" };
import promotionEvaluationCases from "../cases/promotion-evaluation.json" with { type: "json" };
import quantityForAmountCases from "../cases/quantity-for-amount.json" with { type: "json" };
import saleTotalsCases from "../cases/sale-totals.json" with { type: "json" };
import syncBranchPullCases from "../cases/sync-branch-pull.json" with { type: "json" };
import syncPullCases from "../cases/sync-pull.json" with { type: "json" };
import syncPushCases from "../cases/sync-push.json" with { type: "json" };
import textInputCases from "../cases/text-input.json" with { type: "json" };
import amountSumSchema from "../schemas/amount-sum-cases.schema.json" with { type: "json" };
import businessSetupResponseSchema from "../schemas/business-setup-response.schema.json" with { type: "json" };
import couponClaimRequestSchema from "../schemas/coupon-claim-request.schema.json" with { type: "json" };
import couponClaimResponseSchema from "../schemas/coupon-claim-response.schema.json" with { type: "json" };
import couponDefinitionSchema from "../schemas/coupon-definition-cases.schema.json" with { type: "json" };
import couponSchema from "../schemas/coupon.schema.json" with { type: "json" };
import lineAmountSchema from "../schemas/line-amount-cases.schema.json" with { type: "json" };
import lineTaxSchema from "../schemas/line-tax-cases.schema.json" with { type: "json" };
import packagePriceSchema from "../schemas/package-price-cases.schema.json" with { type: "json" };
import promotionEvaluationSchema from "../schemas/promotion-evaluation-cases.schema.json" with { type: "json" };
import promotionRuleSchema from "../schemas/promotion-rule.schema.json" with { type: "json" };
import quantityForAmountSchema from "../schemas/quantity-for-amount-cases.schema.json" with { type: "json" };
import saleTotalsSchema from "../schemas/sale-totals-cases.schema.json" with { type: "json" };
import syncBranchPullResponseSchema from "../schemas/sync-branch-pull-response.schema.json" with { type: "json" };
import syncPullQuerySchema from "../schemas/sync-pull-query.schema.json" with { type: "json" };
import syncPullResponseSchema from "../schemas/sync-pull-response.schema.json" with { type: "json" };
import syncPushRequestSchema from "../schemas/sync-push-request.schema.json" with { type: "json" };
import syncPushResponseSchema from "../schemas/sync-push-response.schema.json" with { type: "json" };
import textInputSchema from "../schemas/text-input-cases.schema.json" with { type: "json" };
import valuesSchema from "../schemas/values.schema.json" with { type: "json" };

const ajv = new Ajv2020({ allErrors: true });
ajv.addSchema(valuesSchema, "values.schema.json");
ajv.addSchema(couponSchema, "coupon.schema.json");
const validateLineAmountCases = ajv.compile(lineAmountSchema);
const validateTextInputCases = ajv.compile(textInputSchema);
const validateAmountSumCases = ajv.compile(amountSumSchema);
const validateLineTaxCases = ajv.compile(lineTaxSchema);
const validateSaleTotalsCases = ajv.compile(saleTotalsSchema);
const validateQuantityForAmountCases = ajv.compile(quantityForAmountSchema);
const validatePackagePriceCases = ajv.compile(packagePriceSchema);
const validatePromotionEvaluationCases = ajv.compile(promotionEvaluationSchema);
const validatePromotionRule = ajv.compile(promotionRuleSchema);
ajv.addSchema(promotionRuleSchema, "promotion-rule.schema.json");
const validateCoupon = ajv.getSchema("coupon.schema.json")!;
const validateCouponDefinitionCases = ajv.compile(couponDefinitionSchema);
const validateCouponClaimRequest = ajv.compile(couponClaimRequestSchema);
const validateCouponClaimResponse = ajv.compile(couponClaimResponseSchema);
const validateSyncPushRequest = ajv.compile(syncPushRequestSchema);
const validateSyncPushResponse = ajv.compile(syncPushResponseSchema);
const validateSyncPullQuery = ajv.compile(syncPullQuerySchema);
const validateSyncPullResponse = ajv.compile(syncPullResponseSchema);
const validateSyncBranchPullResponse = ajv.compile(syncBranchPullResponseSchema);
const validateBusinessSetupResponse = ajv.compile(businessSetupResponseSchema);

describe.each([
  ["text input cases", validateTextInputCases, textInputCases],
  ["amount sum cases", validateAmountSumCases, amountSumCases],
  ["line tax cases", validateLineTaxCases, lineTaxCases],
  ["sale totals cases", validateSaleTotalsCases, saleTotalsCases],
  ["quantity for amount cases", validateQuantityForAmountCases, quantityForAmountCases],
  ["package price cases", validatePackagePriceCases, packagePriceCases],
  ["promotion evaluation cases", validatePromotionEvaluationCases, promotionEvaluationCases],
  ["coupon definition cases", validateCouponDefinitionCases, couponDefinitionCases],
])("%s", (_description, validate, cases) => {
  test("follow their schema", () => {
    const isValid = validate(cases);

    expect(validate.errors).toBeNull();
    expect(isValid).toBe(true);
  });
});

describe("text input schema", () => {
  const validValue = textInputCases.values[0]!;

  test.each([
    ["a text read as an unknown kind", { reads_as: "bucket" }],
    ["a number instead of a text", { text: 12.5 }],
    ["an expected value with decimals", { expected_value: 1.5 }],
  ])("rejects %s", (_description, change) => {
    const file = { values: [{ ...validValue, ...change }], rejections: textInputCases.rejections };

    expect(validateTextInputCases(file)).toBe(false);
  });
});

describe("quantity for amount schema", () => {
  const validConversion = quantityForAmountCases.conversions[0]!;

  test.each([
    ["a zero amount in a conversion that must succeed", { amount_cents: 0 }],
    ["a zero price in a conversion that must succeed", { unit_price_e4: 0 }],
    ["an expected quantity with decimals", { expected_quantity_milli: 2.5 }],
  ])("rejects %s", (_description, change) => {
    const file = { conversions: [{ ...validConversion, ...change }], rejections: quantityForAmountCases.rejections };

    expect(validateQuantityForAmountCases(file)).toBe(false);
  });
});

describe("amount sum schema", () => {
  test("rejects a negative amount in a sum that must succeed", () => {
    const file = {
      sums: [{ name: "Negative", amounts_cents: [-1], expected_total_cents: 0 }],
      rejections: amountSumCases.rejections,
    };

    expect(validateAmountSumCases(file)).toBe(false);
  });
});

describe("line tax schema", () => {
  const validLine = lineTaxCases.lines[0]!;

  /** Wraps one line case in a file that is valid except for that case. */
  function fileWithLine(line: unknown): unknown {
    return { lines: [line], rejections: lineTaxCases.rejections };
  }

  test("accepts a well-formed case, so the rejections below mean something", () => {
    expect(validateLineTaxCases(fileWithLine(validLine))).toBe(true);
  });

  test.each([
    ["an exempt line with a rate", { tax_factor: "exempt", tax_rate_bp: 1600 }],
    ["a rate above 100%", { tax_rate_bp: 10001 }],
    ["an unknown factor", { tax_factor: "quota" }],
    ["a rate with decimals", { tax_rate_bp: 16.5 }],
    ["a VAT with decimals", { expected_tax_cents: 5.65 }],
  ])("rejects %s in a line that must succeed", (_description, change) => {
    expect(validateLineTaxCases(fileWithLine({ ...validLine, ...change }))).toBe(false);
  });

  test("accepts an exempt line with a rate of 0", () => {
    expect(validateLineTaxCases(fileWithLine({ ...validLine, tax_factor: "exempt", tax_rate_bp: 0 }))).toBe(true);
  });
});

describe("sale totals schema", () => {
  const validSale = saleTotalsCases.sales[1]!;

  test.each([
    ["an exempt group with a rate", { expected_tax_groups: [{ tax_factor: "exempt", tax_rate_bp: 1600, base_cents: 1, tax_cents: 0 }] }],
    ["a line with an unknown factor", { lines: [{ total_cents: 4094, tax_factor: "quota", tax_rate_bp: 1600 }] }],
    ["a negative line total", { lines: [{ total_cents: -1, tax_factor: "rate", tax_rate_bp: 1600 }] }],
  ])("rejects %s in a sale that must succeed", (_description, change) => {
    const file = { sales: [{ ...validSale, ...change }], rejections: saleTotalsCases.rejections };

    expect(validateSaleTotalsCases(file)).toBe(false);
  });
});

const VALID_AMOUNT_CASE = lineAmountCases.amounts[0];

/** Wraps one amount case in a file that is valid except for that case. */
function fileWithAmountCase(amountCase: unknown): unknown {
  return { amounts: [amountCase], rejections: lineAmountCases.rejections };
}

describe("line amount cases", () => {
  test("follow their schema", () => {
    const isValid = validateLineAmountCases(lineAmountCases);

    expect(validateLineAmountCases.errors).toBeNull();
    expect(isValid).toBe(true);
  });

  test("accept a well-formed case, so the rejections below mean something", () => {
    expect(validateLineAmountCases(fileWithAmountCase(VALID_AMOUNT_CASE))).toBe(true);
  });

  test.each([
    ["a price with decimals", { unit_price_e4: 12.5 }],
    ["a quantity with decimals", { quantity_milli: 3.275 }],
    ["an amount with decimals", { expected_amount_cents: 40.94 }],
    ["a price above the safe integer limit", { unit_price_e4: 9007199254740992 }],
    ["a negative quantity in an amount case", { quantity_milli: -1 }],
    ["a number written as text", { quantity_milli: "3275" }],
    ["an unknown unit", { unit: "bucket" }],
    ["a misspelled field", { expected_amount: 4094 }],
  ])("reject %s", (_description, change) => {
    const brokenCase = { ...VALID_AMOUNT_CASE, ...change };

    expect(validateLineAmountCases(fileWithAmountCase(brokenCase))).toBe(false);
  });

  test("reject a case with no unit", () => {
    const { unit: _unit, ...caseWithoutUnit } = VALID_AMOUNT_CASE!;

    expect(validateLineAmountCases(fileWithAmountCase(caseWithoutUnit))).toBe(false);
  });

  test("reject an empty list of cases", () => {
    expect(validateLineAmountCases({ amounts: [], rejections: lineAmountCases.rejections })).toBe(false);
  });
});

describe("sync push request", () => {
  test.each(syncPushCases.requests.map((entry) => [entry.name, entry.request] as const))("accepts %s", (_name, request) => {
    const isValid = validateSyncPushRequest(request);

    expect(validateSyncPushRequest.errors).toBeNull();
    expect(isValid).toBe(true);
  });

  test.each(syncPushCases.request_rejections.map((entry) => [entry.name, entry.request] as const))("rejects %s", (_name, request) => {
    expect(validateSyncPushRequest(request)).toBe(false);
  });

  test("names the keyword that rejects each bad request", () => {
    for (const entry of syncPushCases.request_rejections) {
      validateSyncPushRequest(entry.request);
      const keywords = (validateSyncPushRequest.errors ?? []).map((error) => error.keyword);

      expect(keywords, entry.name).toContain(entry.reason);
    }
  });

  test("rejects a batch of 101 operations", () => {
    const [first] = syncPushCases.requests[2]!.request.operations;
    const operations = Array.from({ length: 101 }, (_, index) => ({ ...first!, deviceSeq: index + 1 }));

    expect(validateSyncPushRequest({ registerId: syncPushCases.requests[2]!.request.registerId, operations })).toBe(false);
  });
});

describe("sync push response", () => {
  test.each(syncPushCases.responses.map((entry) => [entry.name, entry.response] as const))("accepts %s", (_name, response) => {
    const isValid = validateSyncPushResponse(response);

    expect(validateSyncPushResponse.errors).toBeNull();
    expect(isValid).toBe(true);
  });

  test.each(syncPushCases.response_rejections.map((entry) => [entry.name, entry.response] as const))("rejects %s", (_name, response) => {
    expect(validateSyncPushResponse(response)).toBe(false);
  });
});

/** Reads a query string the way the core does, so each parameter has the type the schema expects. */
function queryObject(query: string): Record<string, string | number> {
  return Object.fromEntries(
    [...new URLSearchParams(query)].map(([name, value]) => [name, /^-?\d+$/.test(value) && name === "limit" ? Number(value) : value]),
  );
}

describe("sync pull query", () => {
  test.each(syncPullCases.queries.map((entry) => [entry.name, entry.query] as const))("accepts %s", (_name, query) => {
    expect(validateSyncPullQuery(queryObject(query))).toBe(true);
  });

  test.each(syncPullCases.query_rejections.map((entry) => [entry.name, entry.query] as const))("rejects %s", (_name, query) => {
    expect(validateSyncPullQuery(queryObject(query))).toBe(false);
  });

  test("names the keyword that rejects each bad query", () => {
    for (const entry of syncPullCases.query_rejections) {
      validateSyncPullQuery(queryObject(entry.query));
      const keywords = (validateSyncPullQuery.errors ?? []).map((error) => error.keyword);

      expect(keywords, entry.name).toContain(entry.reason);
    }
  });
});

describe("sync pull response", () => {
  test.each(syncPullCases.responses.map((entry) => [entry.name, entry.response] as const))("accepts %s", (_name, response) => {
    const isValid = validateSyncPullResponse(response);

    expect(validateSyncPullResponse.errors).toBeNull();
    expect(isValid).toBe(true);
  });

  test.each(syncPullCases.response_rejections.map((entry) => [entry.name, entry.response] as const))("rejects %s", (_name, response) => {
    expect(validateSyncPullResponse(response)).toBe(false);
  });

  test("names the keyword that rejects each bad response", () => {
    for (const entry of syncPullCases.response_rejections) {
      validateSyncPullResponse(entry.response);
      const keywords = (validateSyncPullResponse.errors ?? []).map((error) => error.keyword);

      expect(keywords, entry.name).toContain(entry.reason);
    }
  });
});

describe("sync branch pull response", () => {
  test.each(syncBranchPullCases.responses.map((entry) => [entry.name, entry.response] as const))("accepts %s", (_name, response) => {
    const isValid = validateSyncBranchPullResponse(response);

    expect(validateSyncBranchPullResponse.errors).toBeNull();
    expect(isValid).toBe(true);
  });

  test.each(syncBranchPullCases.response_rejections.map((entry) => [entry.name, entry.response] as const))("rejects %s", (_name, response) => {
    expect(validateSyncBranchPullResponse(response)).toBe(false);
  });

  test("names the keyword that rejects each bad response", () => {
    for (const entry of syncBranchPullCases.response_rejections) {
      validateSyncBranchPullResponse(entry.response);
      const keywords = (validateSyncBranchPullResponse.errors ?? []).map((error) => error.keyword);

      expect(keywords, entry.name).toContain(entry.reason);
    }
  });
});

describe("business setup response", () => {
  test.each(businessSetupCases.responses.map((entry) => [entry.name, entry.response] as const))("accepts %s", (_name, response) => {
    const isValid = validateBusinessSetupResponse(response);

    expect(validateBusinessSetupResponse.errors).toBeNull();
    expect(isValid).toBe(true);
  });

  test("names the keyword that rejects each bad response", () => {
    for (const entry of businessSetupCases.response_rejections) {
      expect(validateBusinessSetupResponse(entry.response), entry.name).toBe(false);
      const keywords = (validateBusinessSetupResponse.errors ?? []).map((error) => error.keyword);

      expect(keywords, entry.name).toContain(entry.reason);
    }
  });
});

/**
 * Definitions that only the code of the evaluators can reject: a JSON Schema cannot compare two dates, know a calendar,
 * compare two fields or two items of a list, or match a list against another one.
 */
const ONLY_THE_CODE_REJECTS = new Set([
  "A range that ends before it starts",
  "A day that does not exist",
  "Version 3 checks a new price the same as version 2: it never stacks",
  "Version 2: a 3x2 that pays as many as it buys",
  "Version 2: a combo that names a product twice",
  "Version 2: a combo whose target is not its products",
  "Version 2: a volume price whose steps do not get cheaper",
  "Version 2: a volume price whose steps go back in quantity",
]);

describe("promotion rule schema", () => {
  test("accepts every rule the evaluations apply, and rejects every rule they skip", () => {
    for (const evaluation of promotionEvaluationCases.evaluations) {
      const skipped = new Set<string>(evaluation.expected_skipped_rule_ids);
      for (const rule of evaluation.rules) {
        const isValid = validatePromotionRule(rule.definition);

        expect(isValid, `${evaluation.name}: ${rule.id}`).toBe(!skipped.has(rule.id));
      }
    }
  });

  test.each(promotionEvaluationCases.rule_rejections.filter((entry) => !ONLY_THE_CODE_REJECTS.has(entry.name)).map((entry) => [entry.name, entry.definition] as const))(
    "rejects %s",
    (_name, definition) => {
      expect(validatePromotionRule(definition)).toBe(false);
    },
  );

  test("leaves to the code only the definitions it cannot see", () => {
    const names = promotionEvaluationCases.rule_rejections.map((entry) => entry.name);

    expect(names).toEqual(expect.arrayContaining([...ONLY_THE_CODE_REJECTS]));
  });
});

/** The coupons that only the code refuses: a day that does not exist and an end before the start look fine to a schema. */
const ONLY_THE_CODE_REJECTS_COUPON = new Set(["A day that does not exist", "An end before the start", "The usage is checked before the validity"]);

describe("coupon schema", () => {
  test.each(couponDefinitionCases.coupons.map((entry) => [entry.name, entry.definition] as const))("accepts %s", (_name, definition) => {
    expect(validateCoupon(definition), JSON.stringify(validateCoupon.errors)).toBe(true);
  });

  test.each(couponDefinitionCases.rejections.filter((entry) => !ONLY_THE_CODE_REJECTS_COUPON.has(entry.name)).map((entry) => [entry.name, entry.definition] as const))(
    "rejects %s",
    (_name, definition) => {
      expect(validateCoupon(definition)).toBe(false);
    },
  );

  test("accepts the rule of every coupon of a percent or an amount as a promotion rule", () => {
    for (const entry of couponDefinitionCases.coupons) {
      if (entry.expected_rule !== null) {
        expect(validatePromotionRule(entry.expected_rule), entry.name).toBe(true);
      }
    }
  });
});

describe("coupon claim schemas", () => {
  const coupon = couponDefinitionCases.coupons[0]!;
  const claim = {
    redemptionId: "0194f000-0000-7000-8000-000000000e01",
    expiresAt: "2027-06-15T18:30:00.000Z",
    coupon: { id: coupon.coupon_id, revision: 1, definition: coupon.definition },
    rules: [{ id: coupon.coupon_id, revision: 1, definition: coupon.expected_rule }],
    unlockedRuleIds: [],
    offlineAllowed: true,
  };

  test("accept a claim and the answer of the core", () => {
    expect(validateCouponClaimRequest({ redemptionId: claim.redemptionId, code: "VERANO10" })).toBe(true);
    expect(validateCouponClaimRequest({ redemptionId: claim.redemptionId, code: "VERANO10", customerId: "0194f000-0000-7000-8000-000000000e02" })).toBe(true);
    expect(validateCouponClaimResponse(claim), JSON.stringify(validateCouponClaimResponse.errors)).toBe(true);
  });

  test.each([
    ["a code in lower case", { redemptionId: claim.redemptionId, code: "verano10" }],
    ["a claim without its idempotency key", { code: "VERANO10" }],
    ["a redemption id that is a UUIDv4", { redemptionId: "0194f000-0000-4000-8000-000000000e01", code: "VERANO10" }],
  ])("refuse %s", (_name, request) => {
    expect(validateCouponClaimRequest(request)).toBe(false);
  });

  test("refuse an answer that unlocks two rules", () => {
    expect(validateCouponClaimResponse({ ...claim, unlockedRuleIds: [claim.redemptionId, coupon.coupon_id] })).toBe(false);
  });
});
