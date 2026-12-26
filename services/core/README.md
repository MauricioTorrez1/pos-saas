# Core service

Modular monolith built with Java 21, Spring Boot 4.1, and Spring Modulith. For now it holds an application that starts and reports its health, ten modules whose boundaries are checked on every build, the money and quantity library, the PostgreSQL tables managed by Flyway, and the endpoint that receives register batches.

| Path | Contents |
| --- | --- |
| `src/main/java/.../core/CoreApplication.java` | Entry point of the service |
| `src/main/java/.../core/<module>/` | One package per module |
| `src/main/java/.../money/` | `Money`, `UnitPrice`, `Quantity`, `LineAmount`, and the VAT of `LineTotals` and `SaleTotals`, outside the modules ([ADR 0020](../../docs/adr/0020-casos-compartidos.md), [ADR 0022](../../docs/adr/0022-libreria-de-dinero.md), [ADR 0023](../../docs/adr/0023-iva-incluido-por-linea.md)) |
| `src/main/java/.../id/` | `Uuid7`, the UUIDv7 generator ([ADR 0034](../../docs/adr/0034-flyway-y-modelo-base.md)) |
| `src/main/resources/db/migration/` | Flyway migrations: the base model, row-level security, the outbox, the audit log and the records that registers upload |
| `src/main/java/.../security/` | Resource server, `TenantFromTokenFilter`, the endpoint permission table and the device credential filter of the registers ([ADR 0039](../../docs/adr/0039-keycloak-oidc-y-tenant-en-el-token.md), [ADR 0042](../../docs/adr/0042-roles-y-permisos-por-endpoint.md), [ADR 0054](../../docs/adr/0054-credencial-de-dispositivo-en-sync-push.md)) |
| `src/main/java/.../tenant/` | `TenantContext` and the transaction manager that pins the tenant ([ADR 0035](../../docs/adr/0035-rls-rol-de-aplicacion-y-tenant-por-transaccion.md)) |
| `src/main/java/.../ingest/` | `OperationRecorder`, the contract that each module implements to store the operations a register uploads ([ADR 0046](../../docs/adr/0046-recepcion-idempotente-en-el-nucleo.md)) |
| `src/main/java/.../events/` | `BusinessEvent`, the contract of every event sent to Redpanda through the outbox ([ADR 0036](../../docs/adr/0036-outbox-con-modulith-y-redpanda.md)) |
| `src/test/java/.../core/` | Startup test and module structure test |
| `src/test/java/.../money/` | Runs the shared cases of [`packages/contracts`](../../packages/contracts/README.md) |

## Money and quantities
The register does the same calculations in TypeScript ([`packages/money`](../../packages/money/README.md)), and the shared cases keep both equal.

```java
Money cable = LineAmount.of(UnitPrice.parse("12.50"), Quantity.parse("3.275", Unit.METER)); // 4094 cents
Money total = Money.sum(List.of(cable, new Money(107)));                                    // 4201 cents

LineTotals line = LineTotals.of(UnitPrice.parse("12.50"), Quantity.parse("3.275", Unit.METER), TaxRate.of(1600));
// line.subtotal() is 3529 cents, line.tax() is 565, and line.total() is 4094
SaleTotals sale = SaleTotals.of(List.of(line));                     // with one TaxGroup per rate
```

The records check their values when they are created. A failure is a `MoneyException` whose `code()` matches the code of TypeScript, such as `FRACTIONAL_PIECE` for half a screw, or `INVALID_TAX_RATE` for an exempt product with a rate. A `LineTotals` whose base and VAT do not come from its total fails with `IllegalArgumentException`, because only a bug builds one.

## Database and migrations
The core needs PostgreSQL 16. Flyway applies `src/main/resources/db/migration` when the service starts, so an empty database is left up to date with no manual steps. **Never edit a migration that was already applied**: Flyway checks its checksum and refuses to start. Write a new `V<n>__<description>.sql` instead.

Every id is a UUIDv7 (`Uuid7.next()`), and each table rejects any other version with a `CHECK`. Every business table carries `tenant_id`.

### Tenant isolation
Row-level security keeps each business apart ([ADR 0035](../../docs/adr/0035-rls-rol-de-aplicacion-y-tenant-por-transaccion.md)). Every table has `ENABLE` and `FORCE ROW LEVEL SECURITY` and a policy on `current_tenant_id()`. The service connects as `pos_app`, a role without `BYPASSRLS` that owns no table, while Flyway runs as the migration role. `TenantAwareTransactionManager` runs `SET LOCAL app.tenant_id` when each transaction begins, taking the business from `TenantContext`:

```java
TenantContext.runAs(tenantId, () -> transactionTemplate.executeWithoutResult(status -> repository.save(branch)));
```

With no tenant set, queries return no rows. **A new table must enable RLS and add a policy in its migration**, or `RowLevelSecurityCoverageTest` fails in CI. The password of `pos_app` is never in a migration: set it once with `ALTER ROLE pos_app PASSWORD '...'`.

Connection settings come from environment variables; passwords have no default:

| Variable | Default | Used by |
| --- | --- | --- |
| `CORE_DB_URL` | `jdbc:postgresql://localhost:5432/pos_saas` | both |
| `CORE_DB_USER` | `pos_app` | the service |
| `CORE_DB_PASSWORD` | none | the service |
| `CORE_MIGRATION_DB_USER` | `pos_admin` | Flyway |
| `CORE_MIGRATION_DB_PASSWORD` | none | Flyway |

Tests start their own PostgreSQL 16.15 with Testcontainers, so they need Docker running.

`OfflineSyncEndToEndTest` (E1-20, [ADR 0066](../../docs/adr/0066-prueba-de-punta-a-punta-sin-internet.md)) also runs the register's own sync code with Node against the core on a free port, so it only runs with `POS_OFFLINE_E2E=true` and the dependencies of `apps/pos` installed. CI sets it in the Java job; locally, `bash scripts/run-offline-sync-e2e.sh` does both.

## Authentication
The core is an OAuth2 resource server that trusts **one** issuer, Supabase Auth ([ADR 0118](../../docs/adr/0118-supabase-auth-en-terraform-hook-y-validacion-del-nucleo.md), [ADR 0125](../../docs/adr/0125-supabase-auth-local-respaldo-y-retiro-de-keycloak.md)). Locally it is the `supabase-auth` service of the Compose `core` profile, behind its gateway; in production, the Supabase project. Keycloak left in AUTH-08. Every request needs `Authorization: Bearer <JWT>` except `GET /actuator/health`. A token must be ES256 with a key of the issuer's JWKS, carry the exact `iss`, the audience and role `authenticated`, and an `exp` (30 s of clock skew); otherwise **401**. `TenantFromTokenFilter` pins the `tenant_id` claim, which only the access token hook of V32 writes, so row-level security and the logs receive it; without it, **403**. The role comes from `app_user` on every request, and an owner without `aal2` gets **403** `mfa_required`. The registers sign their sync with their device credential instead (ADR 0054) and never pass through the JWT decoder.

| Variable | Default | Purpose |
| --- | --- | --- |
| `CORE_AUTH_PROVIDER` | `supabase` | Only `supabase`; any other value (an old `keycloak`) stops the core at start |
| `CORE_OIDC_ISSUER_URI` | `http://localhost:54321/auth/v1` (none in `prod`) | Exact `iss`; the keys come from `<iss>/.well-known/jwks.json` |
| `CORE_AUTH_JWK_SET_URI` | empty | Another address for the same JWKS, only for tests and containers |

`SupabaseAuthContractTest` and every API test built on `SecuredApiTest` start the real `supabase/auth` image with the same `setup-database.sql` as Compose, create accounts through its admin API and sign in for real; owners enroll a TOTP factor. `SupabaseResourceServerTest` covers the edge cases with tokens signed in the test.

### People and invitations (AUTH-05)
The owner lists the people of the business (`GET /users`), invites one (`POST /users/invitations` with an `Idempotency-Key` UUIDv7, which becomes the user id) and deactivates one (`POST /users/{id}/deactivate`). The business is always the one of the token: the body carries none, and a user of another business is not found (404). An invitation calls the Supabase Auth administration API outside any transaction (`/auth/v1/invite`, which sends the e-mail), then writes `app_user`, the `auth_identity` link the token hook reads and an audit entry in one transaction; if that fails, the new account is deleted again. A deactivation sets `active = false`, removes the link (the hook then refuses new tokens), audits it and deletes the account after the commit. The core never keeps the e-mail. See [ADR 0122](../../docs/adr/0122-login-del-panel-con-supabase-auth.md).

| Variable | Default | Purpose |
| --- | --- | --- |
| `SUPABASE_URL` | empty | `https://<ref>.supabase.co`. Empty: invitations answer **503** `invitations_not_configured` |
| `SUPABASE_SECRET_KEY` | empty | Secret key (`sb_secret_...`) from Secret Manager, never in a file. It reaches neither the panel nor the browser |

Locally, run the core with `SUPABASE_URL=http://localhost:54321` and `SUPABASE_SECRET_KEY` set to `SUPABASE_SERVICE_ROLE_KEY` from `.env`: the gateway of the Compose `core` profile passes the `apikey` header on as the bearer token, like a Supabase project, and the invitation e-mail lands in Mailpit (http://localhost:8025).

`UserInvitationTest` covers both businesses, replays, an address that already has an account, deactivation and self-deactivation with an in-memory identity provider.

## Events and the outbox
An event that implements `BusinessEvent` and is annotated `@Externalized("topic::#{tenantId()}")` is saved in `event_publication` inside the transaction that publishes it, and sent to Redpanda after the commit ([ADR 0036](../../docs/adr/0036-outbox-con-modulith-y-redpanda.md)). A rollback publishes nothing; if the broker is down, the row waits and `IncompleteEventPublications` resubmits it. Delivery is at least once, so consumers must be idempotent by `eventId`. Externalized types must live in the root package or in a module. The Kafka client uses `spring.kafka.bootstrap-servers` (`localhost:19092` with the compose `core` profile).

## Catalog import and bulk price change
Two endpoints touch many products at once ([ADR 0062](../../docs/adr/0062-importacion-de-catalogo-y-cambio-masivo-de-precios.md)):

- `POST /imports/catalog` takes a CSV as `text/csv`. Each row is checked and saved on its own, so bad rows come back with their line and reason while the rest load. A product is known by its code, so loading a file again creates nothing. `dryRun=true` only checks, and `report=csv` returns the failed rows as a file.
- `POST /price-changes` raises or lowers prices by a percentage for the products whose name contains `search`. Send `"preview": true` first; to apply, send the `expectedCount` the preview gave. It is all or nothing, and each product keeps its price history, its audit entry and its notice to the registers.

## Shelf labels
`POST /labels` returns a PDF of shelf labels for the chosen `productIds` or for what a `search` finds, with `copies` from 1 to 24 and 240 labels at most per file ([ADR 0065](../../docs/adr/0065-etiquetas-de-anaquel-en-pdf.md)). Each label shows the name, the price of one base unit with VAT, and the code as EAN-13 when it is a valid EAN-13 or as Code 128 otherwise. The layout lives behind `LabelLayout`: `letter-24` (letter paper, 3 by 8) is the first one, and a thermal label printer would be another bean with its own id.

## Audit log
`AuditLog.record(AuditEntry)` appends who did what to which entity, with the value before and after, in the transaction of the change ([ADR 0038](../../docs/adr/0038-bitacora-de-auditoria-solo-agregar.md)). It fails without a transaction. The table is append-only: `pos_app` has no `UPDATE`, `DELETE` or `TRUNCATE`, and a trigger rejects them for every role. Store ids and business values only, never PINs, tokens, card data or needless personal data.

## Receiving register batches
`POST /sync/push` receives the batch that a register uploads from its local outbox ([ADR 0046](../../docs/adr/0046-recepcion-idempotente-en-el-nucleo.md), RF-021). The register authenticates with its device credential (`Authorization: Device <tenantId>.<secret>`, [ADR 0054](../../docs/adr/0054-credencial-de-dispositivo-en-sync-push.md)); the business and the register come from it, never from the body, and a batch that names another register is a `403`: a body with an extra field, including a `tenantId`, is a `400`. Each operation is checked against the shared schema `packages/contracts/schemas/sync-push-request.schema.json` and applied **in its own transaction**, so a batch that fails halfway keeps what was confirmed before.

Idempotency lives in PostgreSQL: `sync_operation` has `UNIQUE (tenant_id, op_id)` and each operation claims its key with `INSERT ... ON CONFLICT DO NOTHING`. The same batch twice, or at the same time from many threads, stores everything once. `device_seq` is kept for information and never used to reject.

| Answer | Meaning |
| --- | --- |
| `200` with `results` | One result per operation handled: `accepted` (stored now), `duplicate` (stored before) or `quarantined` with a `reason` (kept for the owner, never retried). An operation that is not in `results` was not confirmed: send it again |
| `400` | The envelope is malformed (broken JSON, a `registerId` or `opId` that is not a UUIDv7, 0 or more than 100 operations, an unknown field). Nothing was confirmed |
| `503` | The core could not handle even the first operation. Nothing was confirmed |

Records go to the module that owns them through `OperationRecorder` (`pos.ingest`): `sales` (sales, returns), `cash` (sessions, movements, cuts) and `inventory` (adjustments and write-offs), `catalog` (products that registers create and edit: `product.created` keeps the register's id, the typed cost in `product.unit_cost_e6` with the append-only `product_cost_history`, and its first stock as an `opening_balance` entry of `stock_receipt`; `product.updated` applies the edit and keeps disagreeing previous values in `product_register_change`, V34, [ADR 0121](../../docs/adr/0121-el-nucleo-guarda-costo-y-existencia-inicial-de-la-caja.md)) and `purchasing` (suppliers, their codes, sent orders, receipts, payables to suppliers and their payments, and reorder levels). `receivables` keeps the append-only `account_entry` ledger (V27, [ADR 0097](../../docs/adr/0097-apartados-credito-y-abonos.md)): a sale paid on credit charges it, an `account_payment.recorded` pays it, and a return to the account refunds it; a sale on credit without a customer is quarantined, and one that leaves the balance over the limit is kept and written to the audit log as `credit.over_limit`. `GET /receivables/aging` sorts the open balance by age with the payments applied to the oldest charges first, and `GET /customers/{id}/statement` gives a period with its opening and closing balance. `loyalty` keeps the append-only `loyalty_entry` ledger of the tradesmen club (V28, [ADR 0101](../../docs/adr/0101-club-de-maestros.md)): the registers compute every earn, reverse, redeem, restore and expire and send it as `loyalty_entry.recorded`; the core stores it once (a second earn or redeem of a sale, or a second expire of a lot, is skipped by a unique index), quarantines the points of an unknown customer and relays each movement as the `loyalty_entry` feed entity. `points` is a payment method of `sale_payment` and `sale_return_refund` (SAT 05) that never counts in a cut. A receipt enters each line in `stock_receipt` through `InventoryValuation.recordReceipt`, the public API of `inventory`. To accept a new type, add a recorder; `sync` never depends on those modules. Cuts and stock adjustments are also written to the audit log in the same transaction. These tables are append-only and carry `tenant_id` with row-level security. A sale and a cash session also keep the business day a backdated capture chose (`business_date`, V16, [ADR 0076](../../docs/adr/0076-captura-de-ventas-de-un-dia-atrasado.md)); without it a sale counts on the local day of `completed_at` in America/Mexico_City, a day after the one it was recorded on is quarantined, and `SaleLookup.dailySales` adds the sales up by that day. A quarantined operation is stored whole in `sync_operation.raw_operation`.

**Price changes** (`product.price_changed`, E1-40, [ADR 0053](../../docs/adr/0053-recepcion-de-cambios-de-precio.md)) go to `catalog`. The change is stored in `product_price_change` (append-only, `tenant_id`, RLS), audited as `product.price_change` (who, when, before, after) and announced as `ProductPriceChanged` through the outbox, all in one transaction. It is idempotent by `op_id` and by `changeId`. The core never rejects a change for what it does not know yet: a product that is not in the core is kept (the catalog applies the latest change of each product when F0-16 creates it), and a previous price that differs from the one the core holds is kept and marked `discrepancy` for the owner to review (RF-022, E1-19).

```bash
curl -X POST http://localhost:8080/sync/push   -H "Authorization: Device $DEVICE_TOKEN" -H "Content-Type: application/json"   --data @batch.json   # same file twice: the second answer has only "duplicate"
```

## Cash cut reports by e-mail
When a cut is stored, the core publishes `CashCutRecorded` in the same transaction ([ADR 0052](../../docs/adr/0052-reporte-del-corte-por-correo.md), RF-028). An asynchronous listener in `reporting` e-mails the owner a Spanish summary: sales and refunds by payment method, cash taken out or in, expected against counted, and the difference. It holds no customer data. A slow or dead provider never delays `POST /sync/push`.

- **Once per cut.** `cut_report_delivery` has `UNIQUE (tenant_id, cut_id)` and records the state (`pending`, `sending`, `sent`, `failed`, `gave_up`, `rejected`, `skipped`); the call to the provider carries `Idempotency-Key: cut-report-<cutId>`.
- **Bounded retries.** Up to 5 attempts with a wait that doubles from 1 minute; the outbox offers pending events again every 30 seconds and after a restart.
- **Provider.** `EmailSender` is implemented with the [Resend](https://resend.com) HTTPS API (free tier). Without a key the core starts, logs a warning, and each report is `skipped`.
- **Recipient.** `tenant.owner_email`, or `REPORT_DEFAULT_RECIPIENT` until the panel can set it.

| Variable | Default | Purpose |
| --- | --- | --- |
| `RESEND_API_KEY` | none | API key of the e-mail provider; only from the environment |
| `RESEND_FROM` | none | Verified sender, such as `Reportes <reportes@your-domain.com>` |
| `REPORT_DEFAULT_RECIPIENT` | none | Recipient when the business has no `owner_email` |

## Catalog: products, codes and units
`/products` is the catalog of the business ([ADR 0051](../../docs/adr/0051-catalogo-de-productos-codigos-y-unidades.md), RF-001, RF-002). A product has a name, a status (`active` or `inactive`), a **base unit that never changes** (`piece`, `meter`, `kilogram`, `liter`, each of a kind: count, weight, length, volume), any number of codes (barcode or alternate) and optional bulk presentations such as a roll of `"100.000"` m. Quantities are text with 3 decimals. A code points at **one product per business** (`UNIQUE (tenant_id, code)`, `409` otherwise), even after the product is deleted. Its **price** is per base unit, VAT included, in ten-thousandths of a peso (text with 4 decimals), with a tax rate of 16%, 8%, 0% or exempt, and the two SAT keys ([ADR 0056](../../docs/adr/0056-precio-impuesto-y-claves-sat-del-producto.md)).

| Endpoint | Who | What |
| --- | --- | --- |
| `POST /products` | owner, manager | Create; needs an `Idempotency-Key` UUID header, and repeating it answers `200` with the first product |
| `GET /products?q=&page=&size=` | all roles | Search by words of the name (any case or accent) or an exact code; pages from 0, size 1 to 100 |
| `GET /products/{id}` | all roles | Read one |
| `PATCH /products/{id}` | owner, manager | Edit what is sent; a list of codes or presentations replaces the old one |
| `DELETE /products/{id}` | owner, manager | Logical delete (`204`, also if repeated) |
| `PATCH /products/{id}/price` | owner | Change the price (audited, kept in the append-only `product_price_history`) |
| `GET /reports/fiscal-pending` | owner, manager | Products that cannot be invoiced yet because a SAT key is missing (RF-004) |

Setting a price needs `price.change`: a manager creates products without one and the owner sets it. Every change writes its audit entry, publishes the **whole product** (name, base unit, price, tax, barcodes) to the change feed that registers pull ([ADR 0048](../../docs/adr/0048-cambios-hacia-la-caja-con-cursor.md); an inactive or deleted product is a tombstone), and emits `ProductCreated` or `ProductUpdated` through the outbox, all in the same transaction. A price that a register charged (E1-40) is applied to the product and republished.

**SAT keys.** `satProductKey` (`c_ClaveProdServ`, 8 digits) and `satUnitKey` (`c_ClaveUnidad`) are checked for format and against the reviewable files `src/main/resources/sat/c_ClaveProdServ.csv` and `c_ClaveUnidad.csv`. Copy rows from the `catCFDI` file published by the SAT (never from memory) and rebuild, or point `pos.sat.catalog-dir` at a folder with both files to extend them without a rebuild. Only `01010101` ships for products, so the accountant's keys must be added before products become invoiceable.

```bash
curl -X POST http://localhost:8080/products -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  --data '{"name":"Cable THW 12","unit":"meter","unitPrice":"23.2000","taxRateBp":1600,"satUnitKey":"MTR","codes":[{"code":"7501234567890","kind":"barcode"}],"presentations":[{"name":"roll","baseQuantity":"100.000"}]}'
```


## Review of quarantine and discrepancies
What the core could not apply as it arrived waits for the owner or the manager ([ADR 0055](../../docs/adr/0055-revision-de-cuarentena-y-discrepancias.md), RF-022): `sync_operation` rows kept in quarantine, and price changes whose previous price is not the one of the core.

| Endpoint | What it does |
| --- | --- |
| `GET /quarantine`, `GET /discrepancies` | Lists, oldest first, with `status=open` (default), `resolved` or `all`, `limit` (1 to 100) and the `cursor` of the previous page |
| `GET /quarantine/{opId}`, `GET /discrepancies/{id}` | One item; a quarantined operation comes exactly as it arrived |
| `POST /quarantine/{opId}/resolution` | `{"action": "accept"}` applies it again with the same recorder as a push; `{"action": "correct", "reason", "correctedPayload"}` applies another payload under the same `opId`; `{"action": "reject", "reason"}` keeps it out |
| `POST /discrepancies/{id}/resolution` | `accept` or `reject` (with a reason) |

A resolution is final and idempotent: the first answers `201`, the same one again `200`, another one `409`, and an operation that still cannot be applied `422` with nothing changed. Two people resolving at once take one advisory lock per item and the `UNIQUE (tenant_id, kind, subject_id)` of the append-only `review_resolution`, so only one wins and a sale is written once. Each resolution writes, in one transaction, the audit entry (`review.resolved`, who and when, never the reason) and a `review_resolution` change that the register receives with the pull. Reading needs `discrepancy.view` and resolving `discrepancy.resolve`: owner and manager, never the cashier.

## Changes for the registers
`GET /sync/pull?cursor=&limit=` gives a register what changed in the catalog, prices and permissions since its cursor ([ADR 0048](../../docs/adr/0048-cambios-hacia-la-caja-con-cursor.md), RF-023). The business comes from the token and row-level security; any parameter other than `cursor` and `limit` is a `400`. It needs the `sync.pull` permission.

Every change is a row of `sync_change`, numbered per business by `seq`. Taking the next number locks the business row in `sync_change_counter` until the transaction ends, so numbers follow the order of the commits and a change still in flight can never end up behind a cursor. A deletion is a tombstone (`deleted: true`, no `payload`); the table is append-only.

| Answer | Meaning |
| --- | --- |
| `200` with `changes`, `nextCursor`, `hasMore` | Up to `limit` changes (1 to 500, default 200) after the cursor, in order. `nextCursor` is what to send next; with nothing new it is the same cursor. The same cursor gives the same changes |
| `400` | A cursor that is not the `nextCursor` of an earlier answer (or `0`), a `limit` out of range, or an unknown parameter |
| `409` `cursor_ahead` | The cursor is beyond the last change of the business, as after a restore from a backup: start again from `0` |

Modules publish changes through `ChangePublisher` (`pos.feed`), inside the same transaction that changes their data: `publish(type, id, state)` or `publishDeletion(type, id)`. Types today: `product` (with its price and barcodes), `staff_member` and `supplier`. The products module (F0-16) must call it.

```bash
curl "http://localhost:8080/sync/pull?cursor=0&limit=100" -H "Authorization: Device $DEVICE_TOKEN"
## Average cost (inventory)
The weighted moving average cost of a product is computed only in the core ([ADR 0049](../../docs/adr/0049-costo-promedio-en-el-servidor.md), RF-033). It is never stored: `InventoryValuation` replays the ledger of the product (entries in `stock_receipt`, sales, returns, adjustments and write-offs) in the order the events *happened*, so a late sale or a late entry lands where it belongs and recalculating always gives the same result. Costs are integers in millionths of a peso (`unit_cost_e6`, [ADR 0011](../../docs/adr/0011-precision-monetaria.md)), rounded half up. Sales and adjustments do not move the average, a return comes back at the cost of its sale, and stock at or below zero is worth zero.

```java
valuation.recordReceipt(new StockReceipt(opId, productId, Source.PURCHASE, 10_000, 10_000_000, arrivedAt, userId)); // 10 units at $10.00
ProductCost cost = valuation.costOf(productId);   // quantityMilli, averageCostE6, valueCents()
InventoryValue all = valuation.inventoryValue();   // total in cents and products without a known cost
```

## Accounting
The `accounting` module keeps a per-business chart of accounts, each account under a code of the SAT grouping catalog (`sat/codigo_agrupador.csv`, Anexo 24), and a journal that only grows: `journal_entry` and `journal_line` (V49) reject `UPDATE` and `DELETE`, and a deferred constraint trigger refuses an entry whose debits and credits differ by one cent. A mistake is corrected with a reversing entry (`POST /accounting/entries/{id}/reverse`), once.

`JournalGenerator` writes one entry per source (unique on `source_type`, `source_id`): each cash cut (sales by VAT rate, VAT collected and still uncollected on account sales, returns, drawer movements, shortage or overage and the cost of sales at average cost), each cut correction, each account collection outside a session, each purchase receipt and each supplier payment (creditable VAT moves from pending to paid as it is paid). It runs after `CashCutRecorded` and, for businesses that pushed data, every `accounting.generate-every` (5 minutes by default); a failed source is retried on the next run. `AccountingReports` computes the trial balance, the income statement and the cash-basis VAT from the journal, and `AccountingExports` writes CSV (UTF-8 with BOM, CRLF) and the unsigned SAT XML 1.3 of the chart and the trial balance, which need the RFC (`PUT /accounting/settings`). Every endpoint needs `accounting.manage`, which only the owner holds.

## Invoicing (Facturapi)
Other modules depend on the `FiscalInvoicing` interface (`invoicing` root package) and never on the client, so tests use a fake ([ADR 0041](../../docs/adr/0041-cliente-de-facturapi.md)). It creates receivers, stamps invoices (including the `global` object and credit notes), reads and cancels them, and downloads PDF and XML. Amounts use the scales of ADR 0011.

Failures are `FacturapiRejectedException` (4xx, do not repeat), `FacturapiUnavailableException` (5xx, 429, timeout; outcome unknown for writes) and `FacturapiNotConfiguredException` (no key). Only reads are retried; a stamp or cancellation is sent once, so look the invoice up before repeating a doubtful one. Messages and logs never carry the key, bodies or fiscal data; `providerMessage()` may, so show it but do not log it.

| Variable | Default | Purpose |
| --- | --- | --- |
| `FACTURAPI_API_KEY` | empty (calls fail without touching the network) | Secret key of the account; use the test key outside production |

Timeouts and retries are the `facturapi.connect-timeout` (3s), `facturapi.read-timeout` (20s), `facturapi.max-retries` (2) and `facturapi.retry-backoff` (300ms) properties. Tests run against a fake server and need no key.

### Individual invoice (`POST /invoices`)
Invoices a sale the core already received ([ADR 0050](../../docs/adr/0050-factura-individual.md), RF-035). It needs the `invoice.issue` permission (owner and manager).

```json
{ "saleId": "<uuid>", "receiver": { "legalName": "ACME FERRETERIA", "taxId": "ABC010203AB1", "taxRegime": "601", "cfdiUse": "G03", "zipCode": "64000" },
  "paymentForm": "03", "satProductKeys": { "<saleLineId>": "27112700" } }
```
`paymentForm` and `satProductKeys` are optional: the payment form comes from the sale and the SAT product key from `invoicing.default-sat-product-key` until the catalog carries it. Answers: `201` stamped invoice (`fiscalUuid`, `providerInvoiceId`, `totalCents`), `404` unknown sale, `409` already invoiced or being invoiced, `422` invalid fiscal data (field and rule, never the value) or refused by the provider, `503` no API key or no answer from the provider. Sending the same request again is always safe: a doubtful stamping is looked up at the provider (`external_id`) before it is repeated, and the `invoice` table allows one invoice per sale. Only the receiver's RFC is stored; the PDF and XML are downloaded from the provider with `providerInvoiceId`.

### Global invoice (`/invoices/global`)
The sales nobody asked to invoice go into one CFDI to «Público en general» per period ([ADR 0080](../../docs/adr/0080-factura-global.md), RF-036). All three endpoints need `invoice.issue` (owner and manager).

| Endpoint | What it does |
| --- | --- |
| `GET /invoices/global/preview?periodicity=monthly&day=2026-10-01` | The sales of the period not invoiced yet (net of returns), totals per tax rate, payment form, deadline and the live global of the period, if any. Stamps nothing |
| `POST /invoices/global` | `{"periodicity":"monthly","day":"2026-10-01","expectedSaleCount":42}` stamps a closed period. `201` stamped, `409` `already_issued` / `in_progress` / `preview_stale`, `422` `period_not_closed` / `no_sales` / `invalid_request` / refused by the provider, `503` no key, no answer or no issuer ZIP code |
| `GET /invoices/global` | The latest 24 globals, failed attempts included, with `overlappingInvoices` |

`periodicity` is `monthly` (default), `biweekly` or `daily`. The receiver is `XAXX010101000` with regime 616 and the ZIP code of `INVOICING_ISSUER_ZIP_CODE`; each ticket and tax rate is one concept (`01010101`, `ACT`, the folio as identification). A sale is in at most one live global (partial unique index) and a period has at most one live global, so repeating a request after a timeout is safe: the provider is looked up by `external_id` first. A sale invoiced on its own after its global was stamped is still invoiced; the invoice records the global, which must be cancelled with SAT motive 04 and issued again.

### Cancellation and credit notes
A stamped CFDI is never deleted: it is cancelled before the SAT with a motive ([ADR 0082](../../docs/adr/0082-cancelacion-y-nota-de-credito.md), RF-037, RF-038). Cancelling needs `invoice.cancel` (owner only); the rest `invoice.issue`.

| Endpoint | What it does |
| --- | --- |
| `GET /invoices` | The latest individual invoices with their cancellation state, replacement and `superseded` flag |
| `POST /invoices/{id}/cancel` | `{"motive":"02"}`; motive `01` also needs `substituteFiscalUuid`, the UUID of a replacement stamped with `POST /invoices` and `replacesInvoiceId` (SAT relation 04). Motives `01`–`03` |
| `POST /invoices/global/{id}/cancel` | Same body, motives `02`–`04`. An accepted cancellation releases the sales, so the corrected global of the period can be issued |
| `POST /invoices/{id}/cancellation-refresh`, `POST /invoices/global/{id}/cancellation-refresh` | Reads the CFDI at the provider and records whether the receiver accepted or refused |
| `GET /invoices/credit-notes/candidates` | Returns of invoiced sales without a credit note |
| `POST /invoices/credit-notes` | `{"returnId":"…"}` stamps the CFDI of type E related (relation 01) to the invoice of the sale or to the global stamped before the return. One per return |
| `GET /invoices/credit-notes` | The latest credit notes |

The cancellation state is `requested` (asked, outcome unknown), `pending` (the receiver must accept), `accepted`, `rejected` or `failed` (the provider refused the request). A request whose answer was lost is read at the provider before it is sent again. Every change goes to the audit log as `invoice.cancellation.<state>`.


### Self-invoicing portal (`/public/self-invoice`)
A buyer invoices their own ticket without a session ([ADR 0091](../../docs/adr/0091-portal-de-autofactura.md), RF-057). The ticket prints a 12-character code: the last 60 bits of the sale id in Crockford base 32, computed by the register offline and by the generated column `sale.self_invoice_code` (V20). A transaction with no business pinned sees only the sales whose code it set in `app.self_invoice_code` (policy `sale_self_invoice_lookup`); the core then pins that sale's business and stamps through `IndividualInvoiceService`.

| Endpoint | What it does |
| --- | --- |
| `GET /public/self-invoice/challenge` | A signed bot challenge: find a nonce whose `SHA-256(challenge:nonce)` starts with `bits` zero bits. Expires in 5 minutes, works once |
| `POST /public/self-invoice/lookup` | `{"code","totalCents","challenge","solution"}` returns the ticket and its `state`: `AVAILABLE`, `ALREADY_INVOICED`, `OUT_OF_WINDOW` (not the month of the sale), `IN_GLOBAL` or `HAS_RETURNS`. An unknown code and a wrong total both answer `404 ticket_not_found`; 5 wrong totals lock the code for an hour (`429`) |
| `POST /public/self-invoice` | Same plus `privacyNoticeAccepted: true` and `receiver`. `201` with the fiscal UUID and a signed `downloadToken` (24 h). The same RFC again gets the same invoice; another RFC gets `409 already_invoiced` |
| `GET /public/self-invoice/files/{pdf\|xml}?link=` | The file of the invoice as an attachment |

`SELF_INVOICE_SECRET` (32+ characters) signs the challenges and the links; `SELF_INVOICE_POW_BITS` sets the difficulty (16). Answers are `no-store` and never echo fiscal data except the provider's refusal to the caller who sent it.

### Repair status page (`/public/repair-status`)
A customer checks the state of their repair without a session ([ADR 0137](../../docs/adr/0137-consulta-publica-del-estado-de-una-reparacion.md), F2-24). The folio is a counter, so the phone the customer left proves the order is theirs. A transaction with no business pinned sees only the orders whose folio it set in `app.repair_lookup_folio` (policy `repair_order_public_lookup`, V40); the core compares the last 10 digits of the phone in constant time, pins the business of the one order that matches and reads its states under the usual isolation.

| Endpoint | What it does |
| --- | --- |
| `GET /public/repair-status/challenge` | The same signed bot challenge as the self-invoicing portal |
| `POST /public/repair-status/lookup` | `{"folio","phone","challenge","solution"}` returns `folio`, `status`, `receivedAt`, `updatedAt`, `history` (state and date of each change) and `warrantyUntil`. Never a name, phone, device, note or amount. An unknown folio and a wrong phone both answer `404 repair_not_found`; 5 failures lock the folio for an hour (`429`), whether it exists or not; 60 lookups a minute in all (`repair-status.lookups-per-minute`). A body without one of its four fields gets `400 invalid_request`; a missing, wrong or spent challenge `403 challenge_failed` |
### Payment complements (`/invoices/{id}/payments`)
An invoice paid later is issued with `"paymentMethod": "PPD"` in `POST /invoices` (payment form `99`). Each payment received against it stamps a CFDI of type P ([ADR 0095](../../docs/adr/0095-complementos-de-pago.md)).

| Endpoint | Permission | What it does |
|---|---|---|
| `POST /invoices/{id}/payments` `{paymentId, amountCents, paymentForm, paidAt?}` | `invoice.issue` | `paymentId` is a UUIDv7 and the idempotency key; the balance is the total minus the live payments, computed under the invoicing lock (`exceeds_balance`, `already_paid`, `not_ppd`) |
| `GET /invoices/payments` | `invoice.issue` | The latest 50 payments |
| `POST /invoices/payments/{id}/cancel` `{motive: "02"\|"03"}` | `invoice.cancel` | Cancels a complement; once accepted its amount is owed again. An invoice with live payments answers 409 `has_payments` |
| `POST /invoices/payments/{id}/cancellation-refresh` | `invoice.cancel` | Reads where the cancellation stands |

`GET /invoices` adds `paymentMethod` and `balanceCents` (for stamped PPD invoices). Audited as `invoice.payment.stamped` and `invoice.payment.failed`.

### Invoicing settings (`/invoices/settings`)
What the business does when a customer asks for the invoice of a sale already in a stamped global ([ADR 0093](../../docs/adr/0093-venta-en-global-ajuste-por-negocio.md)). `GET` needs `invoice.issue`; `PUT {"saleInGlobalPolicy"}` needs `invoice.settings` (owner only) and is audited as `invoicing.settings.changed`.

| `saleInGlobalPolicy` | Panel (`POST /invoices`) | Portal |
| --- | --- | --- |
| `refuse` | `422` `sale_in_global` | `IN_GLOBAL` |
| `store_only` (default) | Invoices it and flags the global for motive 04 | `IN_GLOBAL` |
| `allow` | Invoices it and flags the global | Invoices it and flags the global |

A global still being stamped always refuses (`409` `in_pending_global` / `IN_GLOBAL`).

## Observability
The core sends traces, metrics and logs over OTLP to the collector of the `observability` profile and errors to Sentry ([ADR 0037](../../docs/adr/0037-observabilidad-del-nucleo.md)). Every log line shows `[service,traceId,spanId,tenant_id]`; spans carry `tenant.id`, and no metric uses it as a label. Never log names, phones, emails, PINs, tokens or card data, only ids.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://localhost:4318` | OTLP/HTTP address of the collector |
| `CORE_TRACING_SAMPLING` | `1.0` | Share of requests that are traced |
| `SENTRY_DSN` | empty (Sentry off) | Where errors are sent |
| `CORE_ENVIRONMENT` | `local` | Environment tag in Sentry |

## Modules
| Module | Responsibility |
| --- | --- |
| `identity` | Businesses, registers, users, and PINs |
| `catalog` | Products, codes, units, prices, and SAT codes (prices and SAT codes arrive with F0-17) |
| `sales` | Sales and returns |
| `payments` | Manually entered card payments (the integrated terminal was cancelled, ADR 0085) |
| `cash` | Register sessions and cash closings |
| `inventory` | The inventory movement ledger and the average cost |
| `purchasing` | Suppliers with their terms, the codes they give to products, the orders sent, the goods received against them (ADR 0090), what they leave owed and its payments (ADR 0094, V25) and the reorder levels ([ADR 0089](../../docs/adr/0089-proveedores-con-condiciones-y-pedidos-sugeridos.md)) |
| `invoicing` | CFDI invoices through Facturapi |
| `sync` | Register batches, cursors, and discrepancies |
| `reporting` | Reports and the audit log |
| `accounting` | Chart of accounts on the SAT grouping code, the immutable journal, its automatic entries, the trial balance, income statement, VAT and the files for the accountant ([ADR 0150](../../docs/adr/0150-contabilidad-polizas-balanza-e-iva.md)) |

## Module boundaries
The root package of a module is its public API, and its subpackages are internal. If `sales` uses `inventory.internal.StockLedger`, `ApplicationModules.verify()` fails with `Module 'sales' depends on non-exposed type`, and the `Java` job in CI turns red. [ADR 0001](../../docs/adr/0001-monolito-modular.md) explains why the core is a modular monolith.

## Commands
Run these from this folder (in PowerShell or CMD, use `mvnw.cmd`). From anywhere else, the Spring Modulith annotation processor writes its output to a `build/` folder in the current directory.

Compile and run the tests:

```bash
./mvnw verify
```

Start the service on port 8080:

```bash
./mvnw spring-boot:run
```

Check that it is running:

```bash
curl http://localhost:8080/actuator/health
```
