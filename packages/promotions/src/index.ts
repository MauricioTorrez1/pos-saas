// The promotions engine and the coupons (F3-10, F3-11, F3-13, F3-15, ADR 0141, ADR 0144, ADR 0150), shared by the register and the owner panel
// (ADR 0145): pure functions, no database and no UI.
export { businessDateOf } from './business-date';
export {
  CouponError,
  couponPromotionRule,
  isCouponInForce,
  isOfflineEligible,
  MAX_PER_BUYER,
  MAX_REDEMPTIONS,
  normalizeCouponCode,
  parseCoupon,
  type CouponBenefit,
  type CouponDefinition,
  type CouponErrorCode,
} from './coupon';
export { distributeCents } from './discount-distribution';
export {
  evaluatePromotions,
  type AppliedRule,
  type EvaluatedLine,
  type PromotionEvaluation,
  type PromotionLine,
  type PromotionMoment,
  type StoredPromotionRule,
} from './promotion-evaluator';
export {
  GROUP_ACTIONS,
  isBusinessDate,
  isCleanText,
  MAX_CODE_LENGTH,
  MAX_CODES,
  MAX_NAME_LENGTH,
  MAX_PRIORITY,
  MAX_PRODUCTS,
  MAX_RULE_VALUE,
  parsePromotionRule,
  PromotionError,
  STACKABLE_ACTIONS,
  type BundleItem,
  type PromotionAction,
  type PromotionErrorCode,
  type PromotionRuleDefinition,
  type PromotionTarget,
  type VolumeTier,
} from './promotion-rule';
