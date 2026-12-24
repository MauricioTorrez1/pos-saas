// The promotions engine of the register (F3-10, F3-11, ADR 0141): pure functions, no database and no UI.
export { businessDateOf } from './business-date';
export {
  evaluatePromotions,
  type EvaluatedLine,
  type PromotionEvaluation,
  type PromotionLine,
  type PromotionMoment,
  type StoredPromotionRule,
} from './promotion-evaluator';
export {
  parsePromotionRule,
  PromotionError,
  type PromotionAction,
  type PromotionErrorCode,
  type PromotionRuleDefinition,
  type PromotionTarget,
} from './promotion-rule';
