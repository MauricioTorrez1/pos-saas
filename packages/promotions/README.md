# Promotions

The promotion rules of schema versions 1 and 2 and their evaluator in TypeScript ([ADR 0141](../../docs/adr/0141-modelo-y-evaluadores-de-promociones.md), [ADR 0144](../../docs/adr/0144-repartidor-de-descuentos-y-promociones-en-caja.md)): pure functions, integers only, no database and no UI. The register applies them without internet and the owner panel previews prices with them ([ADR 0145](../../docs/adr/0145-panel-de-promociones-con-el-evaluador-compartido.md)). The Java twin is `core.promotions.PromotionEvaluator`; the shared cases of [`packages/contracts`](../contracts/README.md) keep both equal.

| Export | What it does |
| --- | --- |
| `parsePromotionRule(definition)` | Checks a definition as the core does, with the same error codes |
| `evaluatePromotions(rules, lines, moment)` | Picks the rules of each line (priority, then discount, then id; stackable ones on top) and rounds in integers |
| `distributeCents(total, weights)` | Spreads a group discount over its lines by largest remainder |
| `businessDateOf(at, timeZone)` | The business day of a moment, `YYYY-MM-DD` |
