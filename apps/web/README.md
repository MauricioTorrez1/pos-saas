# Owner panel

Web panel of the business, built with Next.js (App Router), React, and TypeScript in strict mode. The owner signs in through Supabase Auth (locally, the one of the `core` profile of Compose), sees the business of the token and the role the core returns, and manages the catalog: search, create, edit, import from CSV and change prices in bulk. The decisions are in [ADR 0122](../../docs/adr/0122-login-del-panel-con-supabase-auth.md) and [ADR 0125](../../docs/adr/0125-supabase-auth-local-respaldo-y-retiro-de-keycloak.md) (sign-in) and [ADR 0064](../../docs/adr/0064-pantallas-de-catalogo-del-panel.md) (catalog).

## Run it
1. Start the stack: `docker compose --profile core up -d` (see [Compose](../../infra/compose/README.md)), and migrate the core once (start it or run Flyway), because the token hook of Supabase Auth lives in the core's V32 migration.
2. Create a sign-in from the repository root: `bash scripts/create-local-login.sh tu@correo.local owner` (or `manager`, `cashier`). It asks for the password without showing it, creates the account in the local Supabase Auth and links it to a business. The role is not in the token's account: the core keeps it in `app_user.role` (ADR 0042) and returns it in `GET /me`.
3. Copy [`.env.example`](.env.example) to `.env.local` and fill `PANEL_SESSION_SECRET` (`openssl rand -base64 48`). The other values already point at the local stack.
4. Start the core (`services/core`) if you want to see the connected state, then run `pnpm --filter @pos-saas/web dev` and open <http://localhost:3000>. An owner adds a TOTP factor on the first sign-in; e-mails (invitations, password resets) land in Mailpit at <http://localhost:8025>.

## How the sign-in works with Supabase
Every call to Supabase Auth leaves from the server of the panel (`src/lib/supabase-auth.ts`, plain REST under `/auth/v1`); the browser never sees a token.

| Step | Where | What happens |
| --- | --- | --- |
| 1 | `/auth/sign-in` | E-mail and password (plus Turnstile when `PANEL_TURNSTILE_SITE_KEY` is set) go to `POST /token?grant_type=password` |
| 2 | `/auth/mfa` | An account with a TOTP factor types the code; the session rises to `aal2` |
| 2b | `/auth/mfa/enroll` | An owner without a factor adds one first, because the core answers 403 `mfa_required` to an owner at `aal1`. Anyone signed in may come back to add a second factor |
| 3 | `proxy.ts` | A session past **12 hours** from the sign-in or **1 hour** idle is revoked (`POST /logout`) and closed; one that still owes its second factor goes to that step; a token about to expire is renewed (`grant_type=refresh_token`) |
| 4 | `/auth/reset` → e-mail → `/auth/confirm` → `/auth/new-password` | The reset link carries a `token_hash`; the confirm page trades it only on a click (mail scanners open links), asks for the code first if the account has a factor, then sets the password |
| 5 | `/auth/logout` | `POST` only. Revokes the refresh token in Supabase and clears the cookies |

Rate limits of Supabase count per IP. With `PANEL_SUPABASE_SECRET_KEY` the panel sends the visitor's address in `Sb-Forwarded-For`, taken from `X-Forwarded-For` counting `PANEL_TRUSTED_PROXY_HOPS` entries from the right (what the visitor wrote further left is ignored). Without the key every visitor shares the panel's IP.

The tokens live only inside an encrypted (AES-256-GCM), `HttpOnly`, `SameSite=Lax` cookie, split in chunks when it is large. Scripts cannot read it, and nothing goes to `localStorage`.

## People screen (owner, AUTH-05)
`/users` lists the people of the business and lets the owner invite one (e-mail, name and role) or deactivate one. The panel only calls the core: the core holds the Supabase secret key and sends the invitation, so the key never reaches the panel or the browser. Each form renders a UUIDv7 `Idempotency-Key`, so a double submit invites once. The link of the invitation e-mail opens `/auth/confirm`, and the person picks a password there.

`/promotions` is only for the owner (`promotion.manage`, ADR 0145). It lists the promotion rules with their status on today's business day in Mexico City (active, scheduled, paused, expired) and filters by status. The form builds a schema version 1 rule without JSON (percent off, pesos off per unit or a special price, for products, categories or brands, with dates, priority and a minimum quantity) and previews the price of a sample product with `evaluatePromotions` from `@pos-saas/promotions`, the same code the register runs. Pausing is a `PUT` with `active: false` over the revision shown; archiving is the `DELETE`. A banner reminds the owner that registers older than 0.2.43 stop syncing when they receive a rule.

`/alerts` is only for the owner (`fraud.alert.manage`, ADR 0146). It lists the fraud alerts the core found (returns far above a person's usual, repeated cash shortages, steep price drops without the owner, activity at hours the business almost never works) with the plain-Spanish reason, filters them by status and opens each one with the sales, returns, cuts or price changes involved. The owner marks an alert as reviewed or dismisses it once, with an optional note, runs the rules on demand («Revisar ahora») and tunes their thresholds in `/alerts/settings`.

`/accounting` is only for the owner (`accounting.manage`, ADR 0150). «Pólizas» lists the journal entries of a period and writes the pending ones (each cash cut, cut correction, account collection, purchase receipt and supplier payment gets its own); an entry opens with its lines and can be reversed once with a reason. «Capturar póliza» types a manual entry that must balance. «Catálogo de cuentas» adds and renames accounts under a SAT grouping code. «Balanza», «Estado de resultados» and «IVA» are computed by the core from the journal. «Exportar» stores the RFC and downloads CSV files of the entries, the trial balance and the VAT, and the SAT XML (1.3, unsigned) of the chart and the trial balance of a month, through `/accounting/export/download` so the token stays on the server.

Every new password (invitation, reset, change) is checked against Pwned Passwords with k-anonymity: only the first five characters of its SHA-1 leave the server, with `Add-Padding`. A leaked password is refused. If the service does not answer within 3 s the password is accepted and a warning is logged (fail open, ADR 0122).

## Catalog screens
| Route | Who | What it does | Core endpoint |
| --- | --- | --- | --- |
| `/catalog?q=&page=` | owner, manager | Searches by name or exact code, 50 products per page | `GET /products` |
| `/catalog/new` | owner, manager | Creates a product; only the owner sees the price field | `POST /products` with `Idempotency-Key` |
| `/catalog/{id}` | owner, manager | Edits a product and deletes it; only the owner changes its price | `PATCH /products/{id}`, `PATCH /products/{id}/price`, `DELETE /products/{id}` |
| `/catalog/import` | owner, manager | Checks a CSV file (`dryRun`), shows the report, then loads it | `POST /imports/catalog` |
| `/catalog/price-changes` | owner | Bulk price change by percentage with a preview; a stale preview (409) shows a fresh one | `POST /price-changes` |

Pages read with Server Components and write with Server Actions, so the access token never reaches the browser. Prices and quantities stay as text (`"12.3450"`) from the core to the screen; the panel never turns them into a `number`.

## Invoicing screens
`/invoices/global` (owner and manager, permission `invoice.issue`) issues the global invoice to the general public ([ADR 0080](../../docs/adr/0080-factura-global.md)): pick the periodicity (monthly by default) and a day of the period, check the preview (sales, totals per tax rate, sales left out because they have their own invoice, SAT deadline) and stamp it. Stamping sends the count of the preview; if the sales changed, nothing is stamped and a fresh preview appears. The list below flags a global whose sales were later invoiced on their own, which must be cancelled with motive 04.

`/customers` (owner and manager, permission `customer.private.read`) searches customers by name, phone or RFC, creates one after the privacy notice is accepted (with an `Idempotency-Key`), edits it with the revision it read (409 if someone changed it) and shows their purchases, returns and invoices with the totals bought and refunded ([ADR 0092](../../docs/adr/0092-clientes-y-aviso-de-privacidad.md)). Only the owner sees «Borrar datos del cliente», which empties every personal field and cannot be undone.

`/receivables` (owner and manager, permission `receivables.read`) shows what every customer owes by age, and `/customers/{id}/statement` is the statement of a period made to be printed or saved as a PDF from the browser. The owner sets the credit limit in the customer page (`PUT /customers/{id}/credit-limit`, permission `customer.credit`) ([ADR 0097](../../docs/adr/0097-apartados-credito-y-abonos.md)).

`/invoices` lists the individual invoices with their cancellation and the returns of invoiced sales waiting for a credit note ([ADR 0082](../../docs/adr/0082-cancelacion-y-nota-de-credito.md)). The owner sees «Sustituir» (stamps the replacement of an invoice with errors) and «Cancelar» (SAT motive; motive 01 pre-fills the replacement UUID); «Consultar cancelación» reads a cancellation the customer has not answered. Owner and manager issue credit notes. `/invoices/global` adds «Cancelar» to each stamped global, with motive 04 pre-selected when one of its sales was invoiced on its own.

## Payments of invoices paid later
In `/invoices`, an invoice paid later (PPD) shows what is still owed and «Registrar pago» (amount, SAT payment form, date). The browser draws the payment's UUIDv7 and keeps it only while the outcome is unknown, so a retry never stamps a second complement. «Pagos de facturas a crédito» lists the payments; the owner cancels a complement with motive 02 or 03 ([ADR 0095](../../docs/adr/0095-complementos-de-pago.md)).

## Invoicing settings
`/invoices` ends with «Ajustes de facturación»: what the business does with a sale already in a stamped global ([ADR 0093](../../docs/adr/0093-venta-en-global-ajuste-por-negocio.md)). The owner picks one of three options; a manager sees the one in force.

## Self-invoicing portal
`/factura` is public: the proxy lets it through without a session ([ADR 0091](../../docs/adr/0091-portal-de-autofactura.md)). The buyer types the code and the total of the ticket (the QR of the ticket fills the code with `?codigo=`), then the fiscal data, checked with the SAT rules in `src/lib/self-invoice/fiscal.ts` before anything is sent, and accepts the privacy notice at `/factura/aviso-de-privacidad`. Each request first solves the core's bot challenge in the browser with Web Crypto; Server Actions call the core from the server and limit each visitor address (30 challenges per 10 minutes, 10 invoices per hour). `/factura/archivo?tipo=pdf|xml&enlace=` downloads the files through the signed link.

## Production
The panel and the self-invoicing portal run as one Cloud Run service, `pos-web`, from the standalone image of [`Dockerfile`](Dockerfile) (build it from the repository root: `docker build --file apps/web/Dockerfile --tag pos-web .`). The **Deploy web** workflow rolls out each merge that touches `apps/web` after the owner approves the `production` environment. Settings come from the environment of Cloud Run and the session secret from Secret Manager, never from the image ([ADR 0130](../../docs/adr/0130-panel-y-portal-de-autofactura-en-cloud-run.md); step 22 of [`docs/despliegue-en-la-nube.md`](../../docs/despliegue-en-la-nube.md)).

## Layout
| Path | Contents |
| --- | --- |
| `src/app/` | Pages and Route Handlers (`auth/login`, `auth/callback`, `auth/logout`), the catalog pages and Server Actions (`catalog/`), shelf labels (`catalog/labels`, which downloads a PDF through `catalog/labels/pdf`), and the owner-only paper catalog review (`catalog/paper`, which sends each photo or short scanned PDF to the analytics service through `catalog/paper/read` and exports the approved rows as the register's supplier price-list CSV, ADR 0069) |
| `src/proxy.ts` | Session check, role check, and token renewal for every protected route |
| `src/lib/` | Settings, session sealing, cookies, Supabase Auth calls, identity of the token, route rules, and the core client; `catalog/` holds the catalog client, form checks and decimal text helpers |
| `src/components/` | Small presentational components; `catalog/` holds the table, forms, import and price change panels |
| `e2e/` | Playwright tests, the fake identity provider and the in-memory fake core (`fake-core.ts`) they run against |

## Tests
```bash
pnpm --filter @pos-saas/web test       # Vitest: logic and components
pnpm --filter @pos-saas/web typecheck
pnpm --filter @pos-saas/web test:e2e   # Playwright: builds the panel and signs in with a real browser
```

The first time, install the browser with `pnpm --filter @pos-saas/web exec playwright install chromium`.

The Playwright tests run against `e2e/fake-services.ts`, one small server with a fake Supabase Auth under `/auth/v1` (`e2e/fake-supabase.ts`: ES256 tokens shaped like Supabase's, single-use refresh tokens, and TOTP with one fixed valid code, `123456`, so the runs are deterministic), a fake core that answers `/me` and the catalog endpoints from memory (`e2e/fake-core.ts`), the photo reader and the self-invoice portal. `e2e/sign-in.ts` signs in through the panel's own pages with the password and the code. A change to a catalog contract of the core must update `fake-core.ts` in the same PR. It keeps CI fast and free of containers; the real Supabase Auth is covered by the Testcontainers tests of the core, by `scripts/check-local-auth.sh` in CI and by the manual check above.
