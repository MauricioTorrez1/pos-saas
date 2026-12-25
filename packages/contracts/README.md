# Contracts

JSON schemas and calculation cases shared by the TypeScript register and the Java core. The register has to calculate without internet, so the same rule exists in two languages ([ADR 0009](../../docs/adr/0009-logica-local-typescript.md)). These cases keep both equal: if one language calculates differently, CI turns red. OpenAPI files will join them with the first endpoint.

| Path | Contents |
| --- | --- |
| `schemas/values.schema.json` | Integer scales from [ADR 0011](../../docs/adr/0011-precision-monetaria.md), and the base units |
| `schemas/*-cases.schema.json` | The shape of each file of cases |
| `cases/line-amount.json` | Line amounts: `amounts` must produce a result, and `rejections` must fail |
| `cases/text-input.json` | Numbers typed as text: `values` must be read, and `rejections` must fail |
| `cases/amount-sum.json` | Totals of a sale: `sums` must add up, and `rejections` must fail |
| `cases/line-tax.json` | Lines with VAT included at 16%, 8%, 0%, and exempt: `lines` must split into base and VAT, and `rejections` must fail |
| `cases/sale-totals.json` | Sales with their VAT grouped by rate: `sales` must add up, and `rejections` must fail |
| `cases/quantity-for-amount.json` | Selling by amount: `conversions` must give the largest quantity whose line amount does not pass the amount, and that line amount; `rejections` must fail ([ADR 0086](../../docs/adr/0086-vender-por-importe-lo-que-se-mide.md)) |
| `schemas/promotion-rule.schema.json` | The definition of a promotion rule, versions 1 and 2: what it applies to, when, with which priority and what it does. Version 2 adds a target of every product, volume prices, buy X pay Y (3x2), combos at a fixed price, discounts on the whole order and `stackable` for percentages and amounts ([ADR 0144](../../docs/adr/0144-repartidor-de-descuentos-y-promociones-en-caja.md)). Closed on purpose: a field it does not know makes the rule invalid, so a later field (a coupon, an hour) comes with another `schemaVersion` and an older register skips that rule instead of applying it without the field ([ADR 0141](../../docs/adr/0141-modelo-y-evaluadores-de-promociones.md)) |
| `cases/promotion-evaluation.json` | Promotions: `evaluations` give each line its first rule, every rule that took something off it (`applied`, in order), its base amount, discount and amount, plus the total discount and the skipped rules; a discount of a group or of the whole order is spread over the lines by largest remainder in whole cents, ties to the earlier line. `evaluation_rejections` and `rule_rejections` must fail with the code they name. The register and the core check a definition with the same code, in the same order |
| `cases/package-price.json` | Packages with their own price: `prices` must give the price per unit in e4 and the amount charged for one package, and `rejections` must fail ([ADR 0106](../../docs/adr/0106-venta-por-paquete.md)) |
| `schemas/sync-push-request.schema.json` | The batch the register uploads to `POST /sync/push` and the shape of each of its eighteen kinds of operation, the last eleven being `product.price_changed`, `product.created`, `product.updated`, `supplier.upserted`, `supplier_product.upserted`, `purchase_order.sent`, `reorder_level.set`, `purchase_receipt.recorded`, `customer.upserted`, `supplier_payable.opened` and `supplier_payment.recorded` ([ADR 0040](../../docs/adr/0040-envio-desde-la-caja-con-outbox.md), [ADR 0047](../../docs/adr/0047-editar-precio-de-un-producto-en-la-caja.md), [ADR 0057](../../docs/adr/0057-alta-de-productos-en-la-caja.md), [ADR 0058](../../docs/adr/0058-panel-de-modificacion-de-productos.md), [ADR 0059](../../docs/adr/0059-pedido-al-proveedor-en-la-caja.md), [ADR 0089](../../docs/adr/0089-proveedores-con-condiciones-y-pedidos-sugeridos.md)). `supplier.upserted` is the whole state of a supplier, with its days of credit and of delivery, `supplier_product.upserted` the whole list of codes one supplier gives to one product (empty means none), and `purchase_order.sent` an order that was marked as sent, with its lines copied and its total; drafts never travel. `reorder_level.set` is the minimum, reorder point and maximum of a product, all empty when they are removed. `purchase_receipt.recorded` is what arrived of a sent order, with the real cost of each line and a `lineId` that is the idempotency key of its entry of stock ([ADR 0090](../../docs/adr/0090-recepcion-de-mercancia-contra-el-pedido.md)). `supplier_payable.opened` is what a receipt leaves owed with VAT and its due day, and `supplier_payment.recorded` a payment against it, in cash with the `cashMovementId` the drawer recorded or by transfer with none ([ADR 0094](../../docs/adr/0094-cuentas-por-pagar-a-proveedores.md)). `stock.adjusted` carries an optional `authorizedBy` when a cashier asked with the PIN of an owner. `account_payment.recorded` is a payment on account of a customer with how it came in, and a sale may be paid with `account` (on credit, with its `customerId`) or `layaway` (the pickup of a layaway already paid at the register) ([ADR 0097](../../docs/adr/0097-apartados-credito-y-abonos.md)). A line of `sale.completed` that promotions could touch carries an optional `promotion` with its amount before them and each discount with the rule, its revision and name; a line without it is not revalidated (F3-14, [ADR 0144](../../docs/adr/0144-repartidor-de-descuentos-y-promociones-en-caja.md)) |
| `schemas/sync-push-response.schema.json` | The answer of the core: one result per operation, `accepted`, `duplicate`, or `quarantined` |
| `cases/sync-push.json` | Batches and answers: `requests` and `responses` must pass the schema, and `request_rejections` and `response_rejections` must fail, each naming the schema keyword that rejects it |
| `schemas/sync-pull-query.schema.json` | The query of `GET /sync/pull`: an opaque `cursor` and a `limit` from 1 to 500 ([ADR 0048](../../docs/adr/0048-cambios-hacia-la-caja-con-cursor.md)) |
| `schemas/sync-pull-response.schema.json` | A page of changes to the register: `product` (with its price and barcodes), `staff_member`, `supplier` (with its terms and revision, ADR 0089), `review_resolution` (the decision of the owner about a quarantined operation or a price discrepancy, E1-19) and `promotion_rule` (its revision and its definition, which the envelope does not check, ADR 0141), each the whole state of the entity, or a tombstone with no payload when it was deleted |
| `cases/sync-pull.json` | Queries and pages: `queries` and `responses` must pass, and `query_rejections` and `response_rejections` must fail, each naming the schema keyword that rejects it. Vitest checks them against the schemas and the register's reader; the core runs the same queries and validates its answers with the same schema |
| `src/cases.test.ts` | Checks that the cases follow their schema, and that the schema rejects bad ones |

Each rejection names the error it expects. Both languages use the same codes: `negative_input`, `fractional_piece`, `overflow`, `invalid_format`, `too_many_decimals`, `invalid_tax_rate`, `zero_price`, and `amount_too_small` ([ADR 0022](../../docs/adr/0022-libreria-de-dinero.md), [ADR 0023](../../docs/adr/0023-iva-incluido-por-linea.md)).

## Who runs the cases
| Cases | TypeScript ([`packages/money`](../money/README.md)) | Java ([`pos.money`](../../services/core/src/main/java/io/github/mauriciotorrez1/pos/money/)) |
| --- | --- | --- |
| Line amount | [`line-amount.contract.test.ts`](../money/src/line-amount.contract.test.ts) | [`LineAmountContractTest`](../../services/core/src/test/java/io/github/mauriciotorrez1/pos/money/LineAmountContractTest.java) |
| Text input | [`text-input.contract.test.ts`](../money/src/text-input.contract.test.ts) | [`TextInputContractTest`](../../services/core/src/test/java/io/github/mauriciotorrez1/pos/money/TextInputContractTest.java) |
| Amount sum | [`amount-sum.contract.test.ts`](../money/src/amount-sum.contract.test.ts) | [`AmountSumContractTest`](../../services/core/src/test/java/io/github/mauriciotorrez1/pos/money/AmountSumContractTest.java) |
| Line tax | [`line-tax.contract.test.ts`](../money/src/line-tax.contract.test.ts) | [`LineTaxContractTest`](../../services/core/src/test/java/io/github/mauriciotorrez1/pos/money/LineTaxContractTest.java) |
| Sale totals | [`sale-totals.contract.test.ts`](../money/src/sale-totals.contract.test.ts) | [`SaleTotalsContractTest`](../../services/core/src/test/java/io/github/mauriciotorrez1/pos/money/SaleTotalsContractTest.java) |
| Quantity for amount | [`quantity-for-amount.contract.test.ts`](../money/src/quantity-for-amount.contract.test.ts) | [`QuantityForAmountContractTest`](../../services/core/src/test/java/io/github/mauriciotorrez1/pos/money/QuantityForAmountContractTest.java) |
| Package price | [`package-price.contract.test.ts`](../money/src/package-price.contract.test.ts) | [`PackagePriceContractTest`](../../services/core/src/test/java/io/github/mauriciotorrez1/pos/money/PackagePriceContractTest.java) |
| Promotions | [`promotions.contract.test.ts`](../promotions/src/promotions.contract.test.ts) (`@pos-saas/promotions`, used by the register and the panel) | [`PromotionEvaluationContractTest`](../../services/core/src/test/java/io/github/mauriciotorrez1/pos/core/promotions/PromotionEvaluationContractTest.java) |

Only TypeScript validates against the schema, because the `TypeScript` job runs on every pull request. Java reads the same file with a strict parser, so a case with decimals or a misspelled field also fails there.

## Add a case
The files name their schema, so editors such as VS Code autocomplete and check them as you type.

### A line amount
Add an entry to `amounts` in `cases/line-amount.json`.

```json
{
  "name": "Say what this case protects",
  "unit_price_e4": 20000,
  "quantity_milli": 1000,
  "unit": "piece",
  "expected_amount_cents": 200
}
```

| Field | How to write it | Example |
| --- | --- | --- |
| `unit_price_e4` | Pesos times 10,000 | $2.00 is `20000` |
| `quantity_milli` | Quantity times 1,000 | 1 piece is `1000` |
| `unit` | `piece`, `meter`, `kilogram`, or `liter` | `piece` |
| `expected_amount_cents` | Work it out by hand: `unit_price_e4 × quantity_milli / 100000`, rounding half up | `200` |

A quantity in pieces must be whole: `quantity_milli` is a multiple of 1000.

### A typed number
Add an entry to `values` in `cases/text-input.json`.

```json
{ "name": "Say what this case protects", "text": "3.275", "reads_as": "meter", "expected_value": 3275 }
```

`reads_as` is `amount_cents` (2 decimals), `unit_price_e4` (4 decimals), or a unit, which reads a quantity with 3 decimals.

### A line with VAT
Add an entry to `lines` in `cases/line-tax.json`. It has the fields of a line amount, plus the rate and the three results.

```json
{
  "name": "Say what this case protects",
  "unit_price_e4": 1160000,
  "quantity_milli": 1000,
  "unit": "piece",
  "tax_factor": "rate",
  "tax_rate_bp": 1600,
  "expected_subtotal_cents": 10000,
  "expected_tax_cents": 1600,
  "expected_total_cents": 11600
}
```

| Field | How to write it | Example |
| --- | --- | --- |
| `tax_factor` | `rate` for 16%, 8%, or 0%, and `exempt` for an exempt product | `rate` |
| `tax_rate_bp` | The rate times 100. Exempt is always `0` | 16% is `1600` |
| `expected_total_cents` | The line amount, as in `line-amount.json` | `11600` |
| `expected_subtotal_cents` | `total × 10000 / (10000 + tax_rate_bp)`, rounding half up. Exempt: the total | `10000` |
| `expected_tax_cents` | The total minus the subtotal | `1600` |

### Run them
TypeScript, from the repository root:

```bash
pnpm test
```

Java, from `services/core` (in PowerShell or CMD, use `mvnw.cmd`):

```bash
./mvnw test -Dtest='*ContractTest'
```

## Versioning
The version is in `package.json`. Today both languages live in the same commit, so CI catches any mismatch. The version starts to matter when a register that has not updated talks to a newer server.

| Change | Compatible? | Version |
| --- | --- | --- |
| Add a case, or an optional field | Yes, old readers keep working | Minor |
| Fix a typo in a description | Yes | Patch |
| Change an expected result, or the meaning of a field | No, it changes what a sale costs | Major, with a new ADR |
| Rename or remove a field, make one required, or add a unit that old readers reject | No, old readers fail | Major |
