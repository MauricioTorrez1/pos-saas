// The promotions engine lives in @pos-saas/promotions so the owner panel previews prices with the same code (F3-16,
// ADR 0145). The register keeps importing it from here, with its own checkout layer (F3-14, ADR 0144).
export * from '@pos-saas/promotions';
export {
  applySalePromotions,
  BUSINESS_TIME_ZONE,
  savingsOf,
  type AppliedPromotion,
  type LinePromotion,
  type PromotableLine,
  type PromotedLine,
  type PromotionRuleRecord,
} from './sale-promotions';
