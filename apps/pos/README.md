# Register app

Desktop register built with Electron, React, and TypeScript, using [electron-vite](https://electron-vite.org/) on top of Vite. It keeps its local database up to date and rings up a sale from the keyboard: a scan or a search by name adds a product and updates the totals with VAT. F12 collects the sale with cash, a transfer, or both, shows the change, and prints the ticket. A sale left unfinished by a power cut comes back when the register starts. The real drawer and card terminal arrive in the next tasks of the [roadmap](../../docs/plan/04-roadmap.md).

Electron 45 runs on Windows 10 and later, which covers the machines of [ADR 0002](../../docs/adr/0002-caja-electron.md).

## Layout
| Path | Contents | Where it runs |
| --- | --- | --- |
| `src/main/` | Window, navigation limits, answers to the screen, and the local database | Main process, with Node |
| `src/main/hardware/` | Device interfaces, and their fakes in `fakes/` | Main process, with Node |
| `src/main/sync/` | Outbox, batch sender with retries, change puller and applier, and the transport to the core | Main process, with Node |
| `src/main/checkout/` | Checkout, which drives the devices in the order of ADR 0010, and the states of a sale | Main process, with Node |
| `src/preload/` | The `window.pos` bridge | Sandboxed preload script |
| `src/renderer/` | React screen | Sandboxed renderer, without Node |
| `src/renderer/sale/` | Sale screen: lookup box, lines, totals, and scanner detection | Sandboxed renderer, without Node |
| `src/main/pricing/` | Price changes: who may, one transaction, and the history of prices | Main process, with Node |
| `src/renderer/pricing/` | Dialog to change the price of a product, with the margin | Sandboxed renderer, without Node |
| `src/main/products/` | Adding products: who may, validation, barcodes, first stock, and one transaction | Main process, with Node |
| `src/renderer/products/` | The product form shared by the new product dialog and the product panel | Sandboxed renderer, without Node |
| `src/renderer/appearance/` | Dialog where the owner changes how the register looks | Sandboxed renderer, without Node |
| `src/renderer/checkout/` | Payment screen: the method chosen with E, T or S, cash received, transfer with its reference, and the change | Sandboxed renderer, without Node |
| `src/renderer/recovery/` | Dialog that asks about the sales left pending | Sandboxed renderer, without Node |
| `src/shared/` | Types and channel names used on both sides of the bridge | Compiled into each side |
| `e2e/` | Startup, database, sale, and recovery tests with Playwright, and the crash drill | Test runner, driving the built app |

## How the screen stays away from Node
- **Window:** `contextIsolation` and `sandbox` are on, and `nodeIntegration` is off. The startup test reads these settings from the running window and checks that `require` and `process` do not exist on the screen.
- **Bridge:** the screen can only call the functions of `PosApi`, and the main process rejects calls from any other page.
- **Foreign pages:** the window cannot navigate away from the register screen or open new windows, so the bridge is never offered to another site.
- **Injected code:** the Content Security Policy in `index.html` only allows scripts and styles from the app itself.
- **Compile time:** `tsconfig.web.json` has no Node types, so screen code that uses `process` or `node:fs` does not compile.
- **Imports:** `src/main/screen-boundary.test.ts` fails if any file in `src/renderer` or `src/shared` imports Electron or a file from `src/main` or `src/preload`, such as a device or its fake.

## Top bar and notices
The top bar stays in one row from 1366 px wide ([ADR 0098](../../docs/adr/0098-avisos-compactos-y-menu-agrupado.md)). On the left: business, person, the cash chip and who opened the shift (the full date is in its tooltip). On the right, grouped menus, each entry with its key:

| Menu | Entries |
| --- | --- |
| Venta | Ventas `Shift+F4`, Devolución `F4`, Cotizaciones `Shift+F12`, Apartados `Shift+F6`, Reparaciones `Ctrl+F1` |
| Clientes | Clientes `Shift+F5`, Por cobrar `Shift+F7` (owner) |
| Inventario | Faltantes `Shift+F2`, Pedido a proveedor `Shift+F11` |
| Caja | `F3` |
| Dueño | Administración `F1`, Resumen `F11`, Ajustes `Shift+F9`, Apariencia `F9` |
| Salir | `F6` |

A menu with only one entry for that person is a plain button. Menus open with a click, Enter or ↓, move with the arrows, Home and End, jump with ← →, and close with Esc or a click outside, giving the keyboard back to the lookup box. The keys work without opening any menu.

Notices (backdated capture, cash not open, suggested withdrawal, cut before closing) sit in their own row between the bar and the sale, one slim line each, so they never take the sale's room. «ver más» shows the rest, and non-critical ones close with ×. Critical ones (backdated capture, cash not open) show everything and cannot be closed.

## Sale screen
The lookup box always holds the keyboard, so a scan lands there even after a click somewhere else. The decisions behind the screen are in [ADR 0024](../../docs/adr/0024-pantalla-de-venta.md).

| Key | What it does |
| --- | --- |
| Enter | Adds the product with that exact code or, for typed text, the highlighted match |
| ↑ ↓ | Moves through the matches or, with no matches, through the lines of the sale |
| + − | Adds or takes away one unit of the selected line, when the box is empty |
| Supr | Removes the selected line, when the box is empty |
| Esc | Clears the box and the matches |
| F9 | Opens the appearance dialog |
| F7 | Opens the dialog to change the price of a product |
| F5 | Opens the form to add a product that is not in the catalog |
| F10 | Opens the panel of a product: edit it, change its price, adjust its stock |
| F11 | Opens the summary of the business |
| Shift+F11 | Opens the orders to suppliers: suppliers, drafts, sent orders, and the files to send |

A barcode scanner acts as a keyboard, so the register tells it apart by speed: at least 4 characters with no more than 50 ms between them. Only what happens to an unknown code changes: from the scanner it shows a warning, and from a person it searches by name.

Search runs on an FTS5 index in the local database. It matches the beginning of each word and ignores accents and capitals. With 5,000 products on the development PC, adding a scanned product took 24.5 ms at the 95th percentile, against a limit of 100 ms.

**F2** sells something that is not in the catalog: type what it is, the price of each (VAT included) and how many pieces. The owner approves a price typed by hand, either by being signed in or, when a cashier sells it, with the owner's PIN. Each one is written to the audit log with who approved it, and it never moves stock ([ADR 0033](../../docs/adr/0033-articulo-varios-con-precio-libre.md)). Price lists are not built yet.

Until the real catalog arrives with F0-16, the register fills an empty catalog with sample products marked `is_sample`. Their barcodes are valid EAN-13 codes that start with 2, a range reserved for use inside a store. `2000000000107` is the first one, a hammer at $116.00.

## Change the price of a product
The owner can change the price of a product that is already in the catalog ([ADR 0047](../../docs/adr/0047-editar-precio-de-un-producto-en-la-caja.md)). **F7** on the sale screen opens "Cambiar precio" on the product the cashier is pointing at (the highlighted match, or else the selected line) or, with none, asks to find one. In the inventory of the administration, the view of a product has a **Cambiar precio** button and **F8**. The dialog shows the current price with VAT included and its margin over the last known cost, and while the new price is typed it shows "before → after" with the new margin, and a warning when it falls below the cost. **F2** saves and **Esc** cancels.

| Rule | How it works |
| --- | --- |
| Who | The owner signed in. A cashier types the PIN of an owner, with the usual tries and lock. A wrong PIN, a lock, or a missing PIN is written in the audit log as `product.price_change_denied` |
| Price | Pesos with VAT included and up to 4 decimals ([ADR 0011](../../docs/adr/0011-precision-monetaria.md)), read without `float`. Zero is refused, and so is anything above $1,000,000.00 |
| One transaction | The new price, a row in `product_price_change`, the `product.price_change` audit entry (who, when, before, after), and the `product.price_changed` operation in `sync_outbox` are written together or not at all |
| Sales already made | They keep the price on their own lines. Nothing in `sale`, `sale_line`, or a ticket is touched |
| Sale in progress | Its lines keep the price they show. If the catalog says the price changed, the screen offers the sale once more with those prices, and the main process honors one only if it is the price the owner just replaced. A new sale gets the new price |
| Offline | Nothing needs the core. The operation waits in the outbox and travels in order; its shape is in [`packages/contracts`](../../packages/contracts/README.md) |

Only a person at the register changes a price here. The panel will have its own editor (F0-21), and the core processes `product.price_changed` in E1-17.

## Add a new product
When a customer brings something that is not in the catalog imported from Eleventa, the owner adds it without leaving the sale ([ADR 0057](../../docs/adr/0057-alta-de-productos-en-la-caja.md)). When a search or a scan finds nothing, the warning offers **Dar de alta «what was typed»**, and **F5** opens "Producto nuevo" with that text already loaded: a scanned text goes to the barcode list and the rest goes to the name. **F2** saves and **Esc** cancels. A new product that came from a search is added to the sale in progress.

| Rule | How it works |
| --- | --- |
| Who | The owner signed in. A cashier types the PIN of an owner, with the usual tries and lock. A refusal is written in the audit log as `product.create_denied` |
| What it asks | Name, unit (piece, meter, kilogram or liter), price with VAT included (up to 4 decimals, never zero), VAT rate, an optional cost (up to 6 decimals), barcodes, an optional initial stock (a `Quantity`: 3 decimals, whole pieces), and whether it is active. Every problem shows at once, in Spanish, box by box |
| Barcodes | The scanner types the code and Enter, which adds it to the list. A code that another product already has is refused, naming that product, even if that product was given up |
| Initial stock | It is a `opening_balance` movement of the ledger (`source = 'product_creation'`), never a number written on the product |
| One transaction | The product with its UUIDv7 (made in the register), its codes, the movement, the `product.create` audit entry (who, when, values), and the `product.created` operation in `sync_outbox` are written together or not at all |
| Sales already made | Nothing in `sale`, `sale_line`, or a ticket is touched |
| Offline | Nothing needs the core. The core receives `product.created` in a later task; until then it keeps it for review |

## Edit a product
**F10** on the sale screen opens "Producto" on the product the cashier is pointing at (the highlighted match, or else the selected line) or, with none, asks to find one. In the inventory of the administration, the view of a product has **Modificar producto** and **F9** ([ADR 0058](../../docs/adr/0058-panel-de-modificacion-de-productos.md)). The panel shows the stock, the price, the cost, the margin and the latest movements, and below them the same form as a new product. **F2** saves, **F8** changes the price, **F9** adjusts the stock, and **Esc** closes.

| Rule | How it works |
| --- | --- |
| Who | The owner edits. A cashier sees everything and types the PIN of an owner to save, with the usual tries and lock. A refusal is written in the audit log as `product.update_denied` |
| What it edits | Name, VAT rate, cost, barcodes, unit, and state. The price and the stock have no box: they go through their own dialogs |
| Barcodes | Added and removed from the list. One that another product has, active or given up, is refused, naming that product |
| Unit | Only while the product has no movement in the ledger. After that it is locked, and the main process answers `unit_locked` |
| Giving up | "A la venta" unticked sets `is_active = 0`. The product disappears from the sale and its lookups but nothing is deleted, and it can be brought back. Its codes stay taken |
| Price | The same dialog and service as E1-39 (`PriceChangeService`), so the same rules, PIN and `product.price_changed` |
| Inventory | The same service as the adjustments of the administration (`InventoryService.adjust`), with a reason. The stock is never typed: it is the sum of the ledger. A cashier needs the PIN of an owner |
| Concurrency | Every change of a product raises its `revision`. If the product changed after the panel loaded it, nothing is written (`stale`) and the panel shows how it is now |
| One transaction | The update, the barcodes, the `product.update` audit entry (old and new value of each field), and the `product.updated` operation in `sync_outbox` are written together or not at all |
| Sales already made | Nothing in `sale`, `sale_line`, a ticket or the ledger is touched |

## Summary of the business
**F11** on the sale screen (or **F9** inside the administration) opens "Resumen del negocio" ([ADR 0060](../../docs/adr/0060-tablero-de-indicadores-y-mas-vendidos.md)). It works with no internet, because every number comes from the register's own database: the completed sales, the returns and the stock ledger. A sale abandoned before it was charged, or still open, never counts. A charged sale that was cancelled (given back whole before the period ended) counts neither as a sale nor as a return and shows apart as «Ventas canceladas» ([ADR 0100](../../docs/adr/0100-ventas-canceladas-fuera-del-resumen-y-ventas-del-dia.md)); one cancelled in a later period stays in its own period and its refund is a return of the later one.

- **Period:** day, week (Monday to Sunday), month, year or a custom range, counted in the `America/Mexico_City` time zone, including the days the clocks changed. The arrows move to the previous or next period, and every number is compared with the period right before it.
- **Resumen:** sales with and without VAT, tickets, average ticket, lines per ticket, returns, net sales, cost of goods sold, gross profit and margin, cancellations, sales by way of payment (a sale paid two ways is "mixto"), by hour, by weekday, by day or month and by cashier, and the value of the stock at cost. The charts are drawn as SVG by `BarChart`, with a text for screen readers and the same numbers as a table under "Ver como tabla".
- **Ventas del día (E1-68):** every charged sale of a day (today by default) or of the open cash session, with folio, time, cashier, customer, ways of payment, items, total and state (Completada, Cancelada, Con devolución, A crédito, Día atrasado). Filters by state, cashier, way of payment and folio, customer or product. Each row opens its products, reprints the ticket, or hands the folio to «Ventas» (cancel) or «Devolución» (return), which keep their own permissions. Totals by way of payment give the same net sales as «Resumen» and, for the open session, the sales part of what the cash cut expects. F3 and F4 save the list as Excel or PDF. A cashier sees only what they charged in the open session unless they type the owner PIN.
- **Más vendidos:** top 10, 20 or 50 by quantity, amount or profit. Pieces show whole and kilos, liters and meters show three decimals. Ties always come out in the same order.
- **Inventario:** what ran out, what is about to (it sold in the period as much as what is left), what has stock and did not sell, and what has no cost.
- **Costs with VAT (E1-73):** every cost in the summary (cost of goods sold, gross profit, unit cost and profit of the best sellers, stock value, Excel, PDF, the illustrated report and the cash cut ticket) leads with the VAT of each product and shows the figure without VAT below it; the margin compares VAT-inclusive sales with VAT-inclusive cost. The income statement stays without VAT so it adds up, and shows the cost with VAT beside it ([ADR 0103](../../docs/adr/0103-costos-con-iva-en-el-resumen.md)).
- **Move a sale to another day (E1-74):** in «Ventas», a charged sale rung up on the wrong day moves to today or a day of the backdated window, with a reason and the owner PIN for a cashier. The move is an append-only record and the latest one wins; the sale and every cut stay untouched, and its money stays in the cash session that charged it. A return made inside a backdated capture now counts on that capture's day, so cancelling there no longer leaves a negative net on today ([ADR 0107](../../docs/adr/0107-mover-venta-a-otro-dia.md)).
- **Fill in missing costs (E1-76):** «Inventario» → «Productos sin costo» (`Shift+F1`) lists the active products with no cost, the ones sold in the last 90 days first, and walks through them one at a time: name, stock, «Costo c/IVA» and «Costo s/IVA» (typing one works out the other with the product's VAT), the cheapest linked supplier list cost as a suggestion (F4), «Listo» (Enter), «Saltar» (F3) and «Terminar luego» (Esc). Saving sends the same request as the product panel (F10), so the owner PIN, the audit log and the outbox are the same. Every notice that counts products without cost carries a «Colocar costo» button ([ADR 0110](../../docs/adr/0110-colocar-costo-a-productos-sin-costo.md)).
- **Costs:** the cost the owner typed, or else the weighted average of the entries with a cost in the ledger ([ADR 0049](../../docs/adr/0049-costo-promedio-en-el-servidor.md)). A product with neither is marked "sin costo" and is left out of the profit instead of being guessed.
- **Who sees what:** the owner sees everything. A cashier sees only the sales of their own shift and never receives costs, profit, margins or the stock value; with the PIN of an owner they see the whole summary, the same way as in the price change.
- **Export:** **F3** saves an Excel file (`.xlsx`, written without a library) and **F4** a PDF (printed by Electron's `webContents.printToPDF`). The window to choose where to save is the one of Windows, and a file never has more than the screen had. For the owner, both carry the income statement of the same period.
- **Groups (E1-56):** «Resumen» reads in labeled groups: Ventas, Clientes y tickets, Rentabilidad, Devoluciones y cancelaciones, Formas de pago, Caja (cash in, cash out and the expenses paid from the drawer, sales by cashier) and Cuándo se vende (the charts).
- **Estado de resultados (E1-56, [ADR 0072](../../docs/adr/0072-estado-de-resultados-y-gastos-de-operacion.md)):** owner or owner PIN only. Net sales, cost of goods sold, gross profit, operating expenses, operating profit and net profit before income tax, each with its share of net sales and a plain sentence under it; a detailed view by VAT rate, returns and discounts, the ten products that cost the most and the expenses by concept. For the chosen period or «Desde el inicio». Everything is without VAT: the VAT charged is shown apart, because it belongs to the tax office. Products sold without a cost are counted in the sales, left out of the cost and flagged. From this tab, F3 and F4 save the statement alone.
- **Gastos (E1-56):** the owner (or a cashier with the owner PIN) writes down an expense: a concept from a short list the owner edits, the amount, the day, a note, and whether the cash came out of the drawer. An expense never changes; a mistake is voided with a reason, and everything is in the audit log. One paid from the drawer writes its cash exit in the same transaction (migration 22), so the cut subtracts it once and the statement counts it once; voiding it while that session is open puts the cash back.
- **Reporte ilustrado (E1-57, [ADR 0073](../../docs/adr/0073-reporte-ilustrado-del-negocio-en-pdf.md)):** **F5** saves one PDF of the chosen period for the owner (or a cashier who typed the owner PIN): a cover with the business name, the key numbers against the previous period, the income statement as a waterfall, sales by day, hour, weekday and payment method, the products that brought the most money and what they left, the cost of goods, expenses by concept, cash floats, cuts and differences by cashier, the valued inventory, returns, supplier orders and a glossary. Under each chart a plain «Qué significa» sentence is built from the same integers. The charts are inline SVG written in TypeScript (no library, no network); the page prints on letter paper from a temporary file, with the business name and «Página X de Y» at the foot. Refusals and saved files go to the audit log.

Money is kept in whole cents and costs in millionths of a peso, with no floating point; the rounding of each figure is written in the ADR. The queries are aggregates in SQLite over three indexes added by migration 17: with 5,000 sales and 15,000 lines in a year, the year answers in about 100 ms.

## Order from a supplier
**Shift+F11** on the sale screen, or **F11** on the administration (its summary and the search of the inventory), opens "Pedido al proveedor" ([ADR 0059](../../docs/adr/0059-pedido-al-proveedor-en-la-caja.md)). It lists the orders (drafts first, then the sent ones, with folio, state and estimated total). **F2** starts a new order and **F3** opens the suppliers. Everything works with no internet.

| Rule | How it works |
| --- | --- |
| Suppliers | Name (unique ignoring capitals), optional contact and notes, days of credit (0 is cash on delivery) and days of delivery when known ([ADR 0089](../../docs/adr/0089-proveedores-con-condiciones-y-pedidos-sugeridos.md)). A supplier is given up, never deleted: the orders already sent point at it. For each product, one or several codes or SKUs of the supplier, each with an optional list cost and presentation ("Caja con 12"), apart from the own barcode of the product. A code can belong to several products of one supplier |
| Lines | Found by name, by barcode (the scanner types straight into the box, and a second scan adds one more unit) or by code of the supplier. Quantity with up to 3 decimals and its unit, and an estimated cost from the supplier's list or the product. The amount is whole cents, rounded half up like a sale line, and the total adds the lines that have a cost. Never a decimal number |
| Suggestions | **F7** lists the products at or below their minimum, with what to order to reach the maximum (or twice the minimum), and only the ones the supplier sells once it has codes. It never forces a quantity. The level is set from the line (**Mínimo**): a minimum, an optional reorder point between it and the maximum, and the maximum. Without a reorder point the minimum is one |
| Reorder | **F4** "Reorden" lists, for the whole catalog, the products at or below their reorder point (urgent at or below the minimum), grouped by their cheapest supplier with a code, with the daily sales of the last 30 days, the days the stock lasts, what to order and its amount; the ones nobody sells go last. **F2** "Crear borradores" adds what is missing to the newest draft of each marked supplier, or opens one, and offers to open them. Nothing is sent by itself |
| Draft and sent | **F2** saves a draft, which can be reopened, edited or discarded (**F8**). **F4** asks to confirm and marks it as sent: from then on neither the order nor its lines change, even with SQL by hand. The sent orders are the history |
| Files | **F5** saves an Excel file (`exceljs`, with the codes as text and the amounts worked out by the register) and **F6** a PDF (the engine of Electron prints an escaped HTML page, so no PDF library is needed). Windows asks where to save, and **F9** opens the folder. Both have the name of the business, the supplier, the date, the folio, the lines and the total |
| Stock | An order is a document: it never writes to `stock_movement`. What arrives is posted by a receipt |
| Receipts | **F7** "Recibir mercancía" on a sent order ([ADR 0090](../../docs/adr/0090-recepcion-de-mercancia-contra-el-pedido.md)) starts each line with what is still missing at the cost of the order. The owner types what arrived, its real cost before VAT and the folio of the invoice or delivery note. Each line posts a `purchase` movement with its cost, so the stock and the average cost follow; the typed cost of the product is kept. A partial delivery is one receipt and the rest comes in another; the list says "Recibido en parte" or "Recibido". Short, over, a cost that moved and a document subtotal that does not add up are shown and audited, never refused. Receipts are never edited or deleted |
| Payables | Each receipt opens what it leaves owed with VAT, due the days of credit the supplier had then ([ADR 0094](../../docs/adr/0094-cuentas-por-pagar-a-proveedores.md)). **F5** "Por pagar" shows the aging by supplier and the statement with its running balance. A payment goes against one receipt and never above its balance: in cash it needs the drawer open and leaves it as an outflow the cut counts; by transfer it keeps its reference and does not touch the drawer |
| Cycle counts | **F6** "Conteo cíclico" ([ADR 0096](../../docs/adr/0096-conteos-ciclicos-y-niveles-en-bloque.md)) takes up to 100 products by search, class A of sales, at random or low stock, keeps their stock when it starts and never shows it (a blind count). The review shows each difference and its value and flags what moved meanwhile; approving posts each one as an `adjustment` with the reason "Conteo cíclico CC-0001", sent as `stock.adjusted`. **F7** "Mínimos y máximos" saves the levels of many products with one approval |
| Order day | **F8** "Día de pedido" ([ADR 0104](../../docs/adr/0104-revision-del-dia-de-pedido.md)) sets the weekdays to review everything that is low, optional days of one supplier (only its products), who is asked (owner or anyone) and when (sign-in or cash opening), in the business time zone. That day a notice "Día de pedido" offers the review without interrupting a sale ("Recordarme más tarde" hides it for an hour). The review goes one product at a time through those at or below their reorder point and the ones without levels that ran out but sold in 90 days, with stock, minimum, suggested quantity, main supplier with cost with VAT and last sale: "Sí, pedir" (Enter) puts it on that supplier's draft through «Pedir más» with the chosen quantity, "No pedir" (Esc), back (F3), later (F4) and finish (F2) with the drafts by supplier. Answers are kept per day (local migration 37) so the review resumes. The product panel (F10) sets the same minimum and maximum as "Mínimo de piezas (aviso de faltante)" |
| Who | The owner. A cashier sees everything and types the PIN of an owner to save, send, discard, export or set a minimum. Every refusal is written in the audit log |
| One transaction | Each change, its audit entry and, when it travels, its operation in `sync_outbox` (`supplier.upserted`, `supplier_product.upserted`, `reorder_level.set`, `purchase_order.sent`, `purchase_receipt.recorded`, `supplier_payable.opened`, `supplier_payment.recorded`) are written together or not at all. Drafts do not travel. The core keeps them in its `purchasing` module and sends each supplier back to the registers, which keep the copy with the highest revision |


## Supplier price lists
In the suppliers, the owner picks a supplier and presses **F5** "Lista de precios" ([ADR 0068](../../docs/adr/0068-listas-de-precios-de-proveedores-y-comparador.md)). Cashiers do not see it, and its channels refuse them.

| Rule | How it works |
| --- | --- |
| File | Excel `.xlsx` or CSV, up to 20 MB and 20,000 items. The header is found in the first 15 rows. The CSV of a paper catalog (E1-53, `supplier_code,description,purchase_unit,pieces_per_unit,cost`) is recognized without choosing columns. |
| Columns | Code, description and cost are required; presentation, pieces per presentation and barcode are optional. The choice is remembered per supplier. |
| Money | Costs in pesos with up to 6 decimals ("$1,234.50" works). The screen asks whether they include VAT (default no, then the last answer for that supplier); each item keeps that basis, and the summary of the list says «costos con IVA» or «sin IVA». If you chose wrong, import the list again. The cost per base unit is the cost of the presentation divided by its pieces, with integers. |
| Replace | Importing replaces the supplier's whole list in one transaction and keeps the date of the list. A file with no readable row keeps the previous list. |
| Links | By the code the product already has with that supplier, then by barcode. The rest are "Sin ligar" and the owner links each one once; the next list remembers it. Imports and links are in the audit log. |

## Compare suppliers
**F6** "Comparar precios" in the suppliers (owner only) searches every active supplier's list without caring about accents: «cinta de aislar» lists each product with every offer per base unit, the cheapest in green and the most expensive in red, with the difference in pesos and percent ([ADR 0068](../../docs/adr/0068-listas-de-precios-de-proveedores-y-comparador.md)). Since E1-65 every cost leads with VAT and says the cost before VAT under it, and the view reads as a chart ([ADR 0087](../../docs/adr/0087-comparador-con-iva-y-grafico.md)).

| Rule | How it works |
| --- | --- |
| VAT | Each cost is worked out with the VAT rate of the linked product (16 % for unlinked items): a list «sin IVA» adds that rate; a list «con IVA» keeps what it said and takes that rate out for the figure before VAT, so a 0 % product is not charged 16 %. Integers only, rounded half up. Draft orders keep the cost before VAT. |
| Summary | On top: products compared and how many are cheaper with another supplier, the possible savings per unit with VAT against today's cost, and the supplier that is cheapest most often. |
| Chart | One card per product: a horizontal bar per supplier with its cost with VAT, the cheapest green and labeled «Más barato», a dark tick at today's cost, the difference against the cheapest and against today's cost in $ and %, the margin at today's sale price, the day of the list («Lista vieja» after 90 days) and its VAT basis. It is a table underneath, so the keyboard and a screen reader read every number. |
| Filters | Order by «Mayor ahorro» (savings against today's cost, then the gap between suppliers) or by name; one supplier; «Solo donde conviene cambiar». |
| Cart | "Agregar" puts the product in the cart with its cheapest supplier; each line can switch supplier and quantity. The screen sends only product, quantity and chosen item; the main process reads the costs again. |
| Orders | **F2** "Crear pedidos" makes one draft per supplier through the usual order save (same owner PIN rules, audit and folio), with the note "Armado en el comparador de precios". |
| PDF | **F5** saves product code, product, quantity, chosen price and supplier, lowest price and its supplier, the total, the possible savings, and two SVG bar charts: products and spend per supplier. Prices and amounts lead with VAT, with the figure before VAT under each one. |
## Equivalent products
**F7** "Productos equivalentes" in the suppliers (owner only) finds the items of different suppliers that are the same product even when they are written differently and have other codes: «BROCAS HSS 1/4" P/METAL» and «Broca de alta velocidad 6.35 mm» ([ADR 0079](../../docs/adr/0079-productos-equivalentes-entre-catalogos.md)).

| Rule | How it works |
| --- | --- |
| Offline rules | `shared/catalog-matching.ts` normalizes accents and plurals, swaps synonyms (built in, plus the owner's own in **F5** "Sinónimos"), reads measures as integers (1/4" = 6.35 mm, gauges, ml, mg, watts) and pack sizes ("c/100"), and scores each pair from 0 to 100. A different measure, material, use or tip scores 0. From 60 it is proposed, from 80 it says "Muy probable". |
| Decisions | Approve, reject ("No son iguales"), rename or remove. Each decision is appended to `catalog_match_decision` (never updated nor deleted) by supplier and supplier code, so it survives re-importing the list, and goes to the audit log. |
| AI help | **F4** "Pedir ayuda a la IA" appears only when `POS_ANALYTICS_URL` and `POS_ANALYTICS_TOKEN` are set. It sends up to 120 ungrouped items with descriptions, units and pieces only, and suppliers as letters: no costs, no supplier names. The rules veto any group they see as a conflict, and the owner still approves each one. |
| Comparator | "Comparar precios" also searches with the synonyms and shows a group's items side by side per base unit. An unlinked item with no pieces but "c/100" in its description is priced per piece, and the table says so. Only items linked to the group's product go to the cart. |

## Packages, boxes and bags
The panel of a product (**F10**) has "Presentaciones": up to 10 ways to sell it whole, each with a name, how many units it holds, and an optional barcode and price with VAT ([ADR 0106](../../docs/adr/0106-venta-por-paquete.md)). Saving one is for the owner, or a cashier with the owner's PIN, and goes to the audit log.

| Rule | How it works |
| --- | --- |
| Choosing | A product with packagings asks "¿Cómo se vende …?" when it is added: **1**–**9**, arrows and Enter, or a click. Keys that arrive as a scanner burst are ignored |
| Package code | Scanning the barcode of a package adds that package at once. It is checked against every product code, like any other |
| The line | Stays in the base unit: one package of 100 is 100 pieces at a price per piece, shown as "1 paquete de 100 (100 pza)". Stock, returns, the cut, F11 and sync see 100 pieces |
| Price | Without its own price, its units at the product price. With one, `packageUnitPriceE4` spreads it per piece, rounded half up in e4, and the main process prices the line from `packagingId` |
| Not for packages | The club price lists and the one-sale price (F7) do not apply to a package with its own price, and a sale with packages cannot be put on layaway |
| Shared barcode | A presentation may carry its own product's barcode, or another presentation's of the same product, never another product's ([ADR 0128](../../docs/adr/0128-mismo-codigo-para-presentaciones-de-un-producto.md)). Scanning a shared code asks «¿Kilo o pieza?» with only the presentations that have it, the base unit first, so Enter takes it; arrows or `1`–`9` choose another. Migration 43 replaced the unique index with triggers that only refuse crossing products |
| Ticket | The line keeps the package name and size, so the ticket says "Pija 1x1 (1 paquete de 100)" even if the packaging changes later |
| By kilo or by piece | A product stocked by the kilo, meter or liter can have a presentation smaller than one unit, such as "Pieza" of 0.012 kg (E1-75, [ADR 0109](../../docs/adr/0109-venta-por-kilo-o-por-pieza.md)). "Calibrar" weighs several pieces to work out one. Choosing it asks how many whole pieces; the line stays in kilos and the ticket says "25 × Pieza a $1.00 (0.300 kg)" |

## Settings, sales list and price for one sale
Since [ADR 0061](../../docs/adr/0061-rediseno-de-la-caja-y-herramientas-del-dueno.md) the register has three more things on the sale screen. The keys below are the defaults; the owner changes them in the settings.

| Key | What it does |
| --- | --- |
| `F7` | Charges the selected line at another price **for this sale only**. The catalog keeps its price, the line is marked, and the audit log gets `sale.price_override`. The base price changes from the product panel (`F10`, then `F8`) |
| `12*` | Typed before a scan or a search, adds 12 of the next product instead of one ([ADR 0102](../../docs/adr/0102-varias-piezas-al-agregar-un-producto.md)). A badge «× 12» shows it is waiting; it is used once, and `Esc` drops it. Pieces must be whole; `2.5*` adds 2.5 m of a measured product without asking again |
| `*` (empty box) or `Shift+F3` | Changes the quantity of the selected line in the quantity dialog, starting from the one it has |
| `Shift+Delete` | Drops the sale being rung up, after asking. Nothing was charged, so only an audit entry is left |
| `Shift+F4` | Opens **Ventas**, the completed sales. A past sale is cancelled there as a return of everything that is left, with a reason and the approval of the owner |
| `Shift+F9` | Opens **Ajustes** (owner only): shortcuts, ticket design with a live sample, the ticket printer with a test print, and the prefix of the card folio |

The ticket design also picks the printer font (A, or the narrow B that fits a third more letters per line) and the letter size (normal, tall, or large), and the sample shows how many letters fit per line ([ADR 0063](../../docs/adr/0063-bitacora-de-faltantes-y-letra-del-ticket.md)). It can also override the business name at the top and write amounts as `$12.50`, `$12.50 MXN` or `MXN 12.50` ([ADR 0067](../../docs/adr/0067-proveedores-en-el-producto-faltantes-editables-y-busqueda-de-ventas.md)).

The ticket design has **Dirección para facturar en línea** (F2-01, [ADR 0091](../../docs/adr/0091-portal-de-autofactura.md)). With the address of the panel's `/factura`, every sale ticket prints it, the code of the sale (`src/shared/self-invoice-code.ts`, the last 60 bits of the sale id in Crockford base 32, so it needs no internet) and a QR (`GS ( k`) that opens the portal with the code filled in. Empty prints neither.

The search bar of **Resumen** (owner, or with the owner PIN) finds any completed sale by ticket folio, product name or barcode, on every date, and says which products matched.

Giving a product up releases its barcodes: they move to an append-only history (`product_code_history`) so a new product can take the same code and name at once, while the sales search by code still finds the old sales. **Dados de baja** (F6 in the product panel while it searches; owner or owner PIN) lists the given-up products with when and who, last price and cost, the stock left (warned when not zero) and the released codes. «Reactivar» gets back the codes nobody else uses, never takes one from another product, and asks for a new name when an active product has the same one (E1-62, [ADR 0084](../../docs/adr/0084-productos-dados-de-baja-liberan-nombre-y-codigos.md)).

When the owner adds a product whose barcode or internal code is in an imported supplier price list (by supplier code, case-insensitive, or by the list's barcode column), the register asks «¿Vincularlo?» with **Sí** (Enter) and **No** (Esc), showing the item, the supplier, the list date and the cost with VAT ([ADR 0085](../../docs/adr/0088-alta-de-producto-vinculada-a-la-lista-del-proveedor.md)). «Sí» fills the cost (and an empty name) and, when the product is saved, links the list item and adds the supplier code with its cost per base unit in the same transaction. Only the owner sees it, because the lists carry the costs.

The product panel lists every supplier of the product, links one more, and has a green «Pedir más» per supplier that adds the product to that supplier's latest draft order (or a new one). Next to it, a yellow «Modificar» turns the row into a form to change the supplier (to an active one that does not sell it yet), its codes and its list cost, moved in one transaction; a red «Eliminar» removes the supplier after a confirmation that names the draft orders of that supplier with the product, which keep it unless the owner ticks «Quitarlo también del borrador». Sent orders never change. Owner or owner PIN, with audit entries (E1-58, [ADR 0074](../../docs/adr/0074-modificar-y-eliminar-el-proveedor-de-un-producto.md)).

Boxes for amounts, quantities and PINs take digits and one decimal point only (`keepNumeric`). The settings live in `register_setting`, so there is no migration. The catalog import reads `.xlsx` as well as CSV with a reader of its own (`main/import/xlsx-reader.ts`), and shows how to title the columns before the file is chosen.

## Missing items
**Faltantes** (`Shift+F2`, or «Inventario» in the top bar) is the log of what customers ask for and the store does not carry ([ADR 0063](../../docs/adr/0063-bitacora-de-faltantes-y-letra-del-ticket.md)). When a search by name finds nothing, the notice offers «Anotar como faltante» with the text already typed.

- Each time is a row of `missing_item_request`; only its notes can change (migration 20). Times of the same item are counted together by a key without accents, capitals or extra spaces.
- The dialog shows the most asked items, the totals, and charts by week and by day of the week, for 30 days, 3 months, a year, or everything.
- Anyone signed in edits the notes of an item. The owner marks it as «Ya lo vendemos», puts it back to pending, or deletes it with the red «Eliminar» after confirming. Each change goes to the audit log.
- «Descargar PDF con gráficas» saves the log of the period with three SVG charts and every item.

## Quotes
**Clientes** (`Shift+F5`, or «Clientes» in the top bar) searches customers by name or phone and adds one at the counter, even without internet, once the customer accepted the privacy notice shown in the form ([ADR 0092](../../docs/adr/0092-clientes-y-aviso-de-privacidad.md)). The sale screen has «Asignar cliente»: the sale keeps its customer (`sale.customer_id`, never changed later) and sends it to the core in `sale.completed`. Quotes can pick a registered customer too. Reading the whole customer (e-mail, fiscal data), changing it or erasing it needs the owner or the owner PIN; the audit log records which fields changed, never their values. Each change raises the customer's revision and travels as `customer.upserted`; the highest revision wins. The customer view shows their purchases, returns and quotes at this register.

**Credit, payments on account and layaways** ([ADR 0097](../../docs/adr/0097-apartados-credito-y-abonos.md)). Each customer has a credit limit only an owner sets («Clientes» → «Cuenta de …» → «Cambiar límite»). When the sale has a customer, the payment screen shows «A crédito» (`F8` puts the rest on credit); a trigger writes the charge in `account_entry` in the same transaction as the payment, and the check of the limit runs right before it without yielding. Passing the limit, or selling on credit while a configured core has not been reached for five minutes, needs the PIN of an owner and lands in the audit log. A payment on account (cash, transfer or typed card with its folio) never passes the balance and counts in the cash cut; the aging (0–30, 31–60, 61–90, 90+ days) applies payments to the oldest charges first, and the statement prints on the ticket printer. «Apartar» turns a sale with a customer into a layaway with a deposit of at least 10 % and 30 days; it reserves the goods without a stock movement (the kardex shows «Apartado» and «Disponible»), its payments count in the cut, and «Entregar mercancía» completes a sale paid with `layaway` once the balance is zero. Cancelling (with a refund in cash less what the owner keeps) and extending need an owner. «Por cobrar» (owners) lists the aging of every customer.

**Tradesmen club** ([ADR 0101](../../docs/adr/0101-club-de-maestros.md)). «Clientes» → «Club de maestros» (`Shift+F8`) holds the price lists (a discount off the public price plus special prices per product), the points rules and the club report; «Club de …» in a customer enrolls them with a trade and a list (owner, or a cashier with the owner's PIN). A member's sale is priced with their list as soon as they are attached, and again in the main process when the sale is saved; a list price never goes below the cost with VAT nor above the public price, and each line shows the public price next to it. A paid sale earns `floor(paid / cents per point)` on the lines above the margin floor; credit earns when the payment on account comes in. Points are redeemed at checkout as the `points` method (SAT 05), in whole points, never below the cost of the sale and never in the cash cut. Returns take back the points of what came back and give back the points spent, and points can expire after N months (off by default). Every movement is an append-only `loyalty_entry` (migration 36) synced as `loyalty_entry.recorded`; the ticket prints the savings, points earned, redeemed and the balance.

**Cotizaciones** (`Shift+F12`, or «Venta» in the top bar) is a panel of its own for quotes ([ADR 0077](../../docs/adr/0077-cotizaciones-en-la-caja.md)). Cashiers and owners create them with an optional customer name and phone, products by barcode or name, quantities in the unit of each product, notes, and a last valid day (15 days by default).

- A quote lives in `quote`, `quote_line`, `quote_status` and `quote_print` (migration 24) and never writes stock, sales, payments or cash: it does not show in cuts, the summary or the inventory. Each line copies the name, unit, price (e4) and VAT rate at the time it was quoted; the price always comes from the catalog in the main process.
- The status is an append-only history (`draft`, `converted`, `cancelled`) guarded by triggers. «Vencida» is worked out when it is read. An open quote is edited keeping its quoted prices; an expired one that is edited is quoted again at today's prices. «Duplicar» makes a new quote at today's prices.
- The list searches by folio (`COT-000012`), customer, phone or product, without accents or capitals, and filters by status.
- «Imprimir» shows a preview and prints on the ticket printer with the owner's ticket design, under «COTIZACIÓN», with its validity and a foot that says it is not a sale or a tax receipt. From the second print it says «REIMPRESIÓN».
- «Convertir en venta» rings the quote up on an empty sale. While it is valid, each line goes at its quoted price (a «price for this sale only» when today's differs, with a warning); an expired quote goes at today's prices. Once that sale is collected, the quote becomes `converted` with the sale id.
- Its author or an owner cancels a quote with a reason; a cashier cancels someone else's quote with the owner PIN. Every step goes to the audit log.

**Reparaciones** (`Ctrl+F1`, or «Venta» in the top bar) receives the devices customers leave at the workshop ([ADR 0132](../../docs/adr/0132-ordenes-de-reparacion-folio-y-estados.md)). Each order gets a folio of this register, also offline: the prefix of the card folio, `R`, the register and its own counter, such as `TLAP-RC1-00001`. It keeps the customer's name and phone, the device, its serial number and accessories, the reported fault, how it arrived, an estimate and a cash deposit, which enters the open drawer as a cash entry so the cut counts it. «Guardar e imprimir» prints the receipt with the folio. An order moves only through the allowed states (received → diagnosing → quoted → in repair ↔ waiting for a part → ready → delivered, plus returned and cancelled); the panel offers only the valid next steps, and the book refuses and audits any other. Cancelling needs the owner's PIN and gives the deposit back in cash. The list finds an order by its folio, its number, the customer's name or phone, or the device. Each order and each change go to the core as `repair_order.received` and `repair_order.status_changed`.

While a device is in repair, «Agregar refacción» takes a spare part by its barcode or name, with its quantity ([ADR 0135](../../docs/adr/0135-refacciones-entrega-cobro-y-garantia-de-reparaciones.md)). Each part is a `repair_part` movement of the stock ledger, so the stock drops at once; «Regresar al inventario» adds the opposite movement and never more than was used. A ready device is handed over with «Entregar al cliente»: the total starts at the quote, the deposit is taken off, the balance enters the open drawer as a cash entry («Cobro de reparación TLAP-RC1-00001») with the change worked out, and the warranty (30 days by default) keeps its last day, shown as «Vigente» or «Vencida». The balance is charged with the same payment form of a sale ([ADR 0138](../../docs/adr/0138-cobro-con-tarjeta-o-transferencia-y-reclamo-de-garantia-de-reparaciones.md)): cash (also offline), a card typed in the separate terminal with its folio and the local card folio `TLAP…` shared with the sales, or a transfer with its reference; only the cash enters the drawer, and the cut expects the card and the transfer. The delivery receipt lists the parts, the total, the deposit, each payment and the warranty. «Reclamar garantía» on a delivered order opens a new linked order at no charge while the warranty is in force; an expired one is refused with its date, and only the owner (or a cashier with the owner's PIN, audited) can open it anyway. Parts go to the core as `repair_order.part_used`, and the delivery travels inside the `repair_order.status_changed` to `delivered`.

## Export the catalog
In Administration, **F12 · Exportar catálogo** saves the whole catalog as a PDF (**F2**), an Excel workbook (**F3**) or a CSV (**F4**), one row per product: status, main and other barcodes, name, unit, suppliers with their codes, cost without and with VAT, price with VAT, VAT, stock from the ledger, gross and net margin, and where the cost comes from ([ADR 0071](../../docs/adr/0071-exportacion-del-catalogo-completo.md)). «Solo activos» (**F5**) starts on; turn it off to include the products that were given up.

- Gross margin = (price without VAT − cost without VAT) ÷ price without VAT. Net margin = the same profit ÷ price with VAT: what stays of each peso charged once the product is replaced and the VAT is paid. The register records no expenses or card fees, so the net margin does not subtract them. Both are one integer fraction rounded once; a product without a cost reads «sin costo».
- Every file ends with the totals (products, stock value at cost and at price) and a legend. The CSV is UTF-8 with a BOM so Excel on Windows shows the accents, with CRLF lines and an apostrophe before any text that would be a formula. The PDF is letter landscape with the header row repeated on every page.
- Only an owner exports it (or a cashier with an owner's PIN, through `OwnerGate`); refusals and every file saved go to the audit log. 5,000 products export in a few seconds without freezing the register: five queries, rows built in slices of 500, and the PDF printed from a temporary file in its own window.

## Sale states and recovery
A sale is saved as `pending_payment` before anything is charged, so a power cut can never leave money without a record ([ADR 0010](../../docs/adr/0010-guardar-antes-de-cobrar.md)). From there it can only become `completed` or `cancelled`, and each change is one transaction. `src/main/checkout/sale-state-machine.ts` gives a clear error, and triggers in the database refuse the same changes if the code ever gets it wrong ([ADR 0025](../../docs/adr/0025-maquina-de-estados-de-la-venta.md)).

The screen sends only products, quantities, and the total the customer sees. The main process prices the sale with the catalog and saves nothing if its total is different. A pending sale counts neither in stock nor in the cash-up: the `counted_sale` view only has completed sales, and a `payment` row only exists for them.

When the register starts, it shows the sales left pending, oldest first, and does not let anyone sell until each one is answered.

![The register asking whether a pending sale was paid](../../docs/capturas/e1-10-venta-pendiente.png)

| Key | What it does |
| --- | --- |
| F2 | The sale was paid. It asks how, with the same form as the payment screen, and records it |
| F4 | The sale was not paid. It stays in the database as cancelled |

The keyboard rests on the dialog rather than on a button, and Esc does nothing, so a scanner or a stray key cannot answer for the cashier.

## Payment
F12 saves the sale as pending and opens the payment screen. If the catalog changed since the cashier built the sale, nothing is saved and a warning says so. The decisions are in [ADR 0026](../../docs/adr/0026-cobro-con-efectivo-transferencia-y-mixto.md).

![The payment screen with $76 in cash and a $40 transfer for a $116 sale](../../docs/capturas/e1-11-cobro-mixto.png)

The screen opens with **Efectivo** chosen and the whole sale on it, so F2 alone collects an exact cash sale. The letters choose the method only while the focus is on the «Forma de pago» buttons, never inside a box, where they belong to the reference or the folio ([ADR 0127](../../docs/adr/0127-teclas-e-t-s-en-el-cobro.md)). The chosen method takes whatever the amounts typed by hand leave.

| Key | What it does |
| --- | --- |
| E | Efectivo: the cash takes the rest |
| T | Tarjeta: the card takes the rest, and the focus goes to the folio of the terminal |
| S | Transferencia (SPEI): the transfer takes the rest, and the focus goes to its reference |
| 0–9 | Typed on the methods, starts the cash received (150 shows the change) |
| Enter | Moves to the next box; from the last one, back to the methods. It never collects, because a scanner ends every code with Enter |
| F2 | Collects. It only works when the payments add up to the total |
| F8 | Puts the rest on credit, when the sale has a customer |
| Esc | Cancels the saved sale and goes back to the products |

Transfers and cards are exact, because a bank gives no change, so the change always comes out of the cash. A card is charged on the standalone terminal, and the cashier types the folio it prints. It is recorded as `card_manual`, and a folio with 13 digits or more is refused because it could be a card number, which the register never keeps (RF-016, [ADR 0028](../../docs/adr/0028-tarjeta-tecleada-cajon-y-cantidades-medidas.md)).

Every card payment also gets a **local folio** of 13 characters, `PPPP` + `RR` + `NNNNNNN`, such as `TLAPC10000001`: the prefix of the business (the first four letters of its name, with at least one letter so it never looks like a card number), the last two characters of the register code (`C1`, or `T1` before connecting) and a counter of the register that never starts again ([ADR 0126](../../docs/adr/0126-folio-local-de-pagos-con-tarjeta.md)). It is given without internet, so two registers never repeat one as long as their codes differ in the last two characters. Choosing the card shows the next one, to type it in the terminal as the reference; after collecting, the screen and the ticket show it under the card payment, and it syncs with the payment. The owner changes the prefix in **Ajustes → Folio de tarjeta**; the counter goes on. A cash payment is recorded for what it paid of the sale, not for what the customer handed over, so the payments of a sale always add up to its total. A transfer without its reference is refused by the screen, by the main process, and by the database. The main process works the payments out again from the saved total, so the screen cannot make a sale complete with the wrong amounts.

After collecting, the screen shows the folio and the change and asks «¿Imprimir ticket?» ([ADR 0075](../../docs/adr/0075-preguntar-si-imprimir-el-ticket.md)). The sale is already saved: Enter prints the ticket with the change, Esc or N leaves it without paper, and either answer starts the next sale. If the printer fails, the usual notice stays with the change until Enter. The owner picks the behavior in **Ajustes → Diseño del ticket → Al cobrar**: «Preguntar siempre» (the default, also for designs saved before), «Imprimir siempre» (no question, as before) or «Nunca imprimir». F8 prints the last ticket again, here or on the sale screen; a sale that left without its ticket prints its first one, without REIMPRESIÓN. In **Ventas**, a sale without its ticket is labeled «Sin ticket» and every sale has a button to print or reprint its ticket. Whether a ticket printed is written in the audit log (`sale.ticket_not_printed`, `sale.ticket_printed`), never in the sale.

## Products sold by length, weight, or volume
Choosing a product that is not sold by piece opens a quantity box with the amount of the line in view: 3.275 m of cable at $12.50 shows $40.94 before anything is added. Enter adds it, and Esc cancels. Above 50 kg, 100 m, or 50 L the box asks for F2 instead of Enter, so typing 125 for 1.25 or the Enter of a barcode scan cannot add a wrong line. New meters add to the line that already has some.

When the customer asks for an amount of money, such as $10 of oakum, **F3** (or a click on **Importe $**) switches the box to the amount: it shows the kilos or meters that amount buys and what the line costs, which is the largest quantity whose amount does not pass what was asked, so the customer never pays more (0.208 kg and $9.98 for $10 at $48.00/kg). A line already charged at another price converts at that price. Zero, or less than 0.001 of the unit, is refused with the smallest amount that works. F3 again goes back to the quantity with the box empty, and the box opens next time the way each product was last added on this register ([ADR 0086](../../docs/adr/0086-vender-por-importe-lo-que-se-mide.md)).

## Ticket
Every completed sale gets a short folio such as `T1-000123`, assigned inside the transaction that completes it, so cancelled sales leave no gap. The ticket shows the business, the folio, the date, each product with its quantity and unit price, the base, the VAT of each rate, the total, each payment, and the change. A reprint says REIMPRESIÓN and leaves the change out, because it is not kept ([ADR 0027](../../docs/adr/0027-ticket-escpos-y-folio-corto.md)).

The drawer hangs from the printer, so it opens only when the printer works. To print on a real printer, share it in Windows and start the register with its name:

```bash
pnpm --filter @pos-saas/pos start
```

with the variable `POS_PRINTER_SHARE` set to the shared printer, such as `\\localhost\TM-T20`. Without it the register sells normally and prints nothing, because a missing printer must never stop a sale.

## Sign in
Nothing works until a person enters with a PIN of four to eight digits, with or without internet. The first start asks for the owner. PINs are kept only as scrypt hashes, five wrong ones in a row lock that person for five minutes (the lock survives a restart), and the main process refuses sales and the catalog while nobody is signed in ([ADR 0029](../../docs/adr/0029-acceso-con-pin-y-sesion-de-caja.md)). F6 signs out.

### Opening float and closing the register

Signing in with the cash closed opens "Abrir la caja" for the opening float ([ADR 0070](../../docs/adr/0070-fondo-de-caja-al-entrar-y-corte-al-salir.md)). A cashier cannot skip it. The owner also sees **Solo administrar** (Esc): products, the summary and the suppliers work, but a sale cannot be charged, and a banner with **Abrir caja** stays until the cash opens. A session of today that is already open, from another shift or from before a restart, is not asked again, and the header says who opened it and when. A session left open on a past day is never today's drawer: today gets a new one, and the sign-in says which days still have a cash without its cut. Every opening goes to the audit log with who and how much.

Closing the window with the cash open (the X, Alt+F4 or the menu) asks first: **Hacer corte de caja** (F2) opens the cut and closes the register after it, **No hacer corte y salir** (F4) leaves the session open and writes it to the audit log, and Esc goes back to work. The main process decides it in the `close` event, so a frozen or crashed screen, or Windows shutting down, never blocks the close; every sale is already committed to SQLite, and the audit log records why the session stayed open.

### Cut ticket

Each cut prints a ticket with everything in it (E1-69, [ADR 0099](../../docs/adr/0099-ticket-del-corte-de-caja.md)): the header (register, cut folio, who opened and closed, business day, «CORTE SUPLEMENTARIO», «REIMPRESIÓN»), every bill and coin as quantity × value, the cash by origin against what was counted, card and transfer, sales by payment method, gross and net sales with and without VAT, cancellations, dropped sales and price overrides. The full version adds indicators (average ticket, largest sale, first and last folio, pieces, credit), cost of goods sold, gross profit and margin, and the 5 best sellers. Sales come from the same queries as the F11 summary, scoped to the cash session, in integer cents.

The owner picks in **Ajustes › Ticket del corte** whether it prints always, asks (default) or never; short or full; and whether a cashier sees cost and profit (off by default; the main process decides it with the role of whoever prints). After the cut, F2 prints, F4 shows the preview at the paper width and F8 saves a PDF. **Cortes anteriores** (F9 in the cash dialog) lists the last 30 cuts to reprint one; it never prints by itself. Every print goes to the audit log.

### Capture a past day
Some days not every sale gets rung up. The next morning, the sign-in screen offers **Día de captura**: today first, then up to 7 days back, never a future day and never before the first cash session ([ADR 0076](../../docs/adr/0076-captura-de-ventas-de-un-dia-atrasado.md)).

| Rule | How it works |
| --- | --- |
| Who | A past day needs an owner: the owner who signs in approves it, and a cashier types the PIN of an owner too. A refusal signs nobody in. The sign-in is in the audit log (`session.backdated_capture`) |
| Banner | The whole session shows «Capturando ventas del martes 17 de noviembre» in the warning color, so nobody rings up today's sales into it |
| Day list | Each past day says «· caja sin corte» when its session was left without a cut, or «· ya tiene corte». A day with a cash without its cut is offered even past the 7 days ([ADR 0078](../../docs/adr/0078-retomar-la-caja-sin-corte-de-un-dia-atrasado.md)) |
| Resume | Choosing a day with a cash without its cut **resumes that same session**: same id, same float, no new float asked, `cash_session.resumed` in the audit log. Its sales are recorded under the person who rings them up, and finishing is its usual cut («Corte de caja del …»). Leaving again without a cut keeps it waiting |
| Cut day | A day already cut opens nothing on its own: the sign-in explains it and asks to tick «Agregar una captura suplementaria». That session is tied to the last cut of the day (`amends_cut_id`), and its **supplementary cut** shows the original cut untouched and the whole day added up |
| No cash that day | The capture opens a session of its own for that day, with its float and its cut, apart from today's drawer (both can be open). Returns and expenses paid from the drawer always use today's drawer |
| Sales | A sale keeps the real moment it was recorded and adds `business_day` and `business_at` (the same local hour on that day). The summary, top sellers, hours, income statement and daily report count it on its day; its stock movements and the kardex carry the day too |
| Ticket | Prints «Captura atrasada del …» under the folio, also on a reprint |
| Sync | `sale.completed`, `cash_session.opened` and `cash_session.closed` carry an optional `businessDate`; the core stores it and falls back to the local day when it is absent |

## Cash
F3 opens everything about the cash of the register. A closed register cannot sell: it opens with a float. Entries and exits of cash need a reason, and a cashier needs the PIN of an owner to take cash out. The register warns, without stopping any sale, when the drawer passes the limit the owner set (,000 at first). The cut counts bills and coins by denomination plus the card and transfer vouchers, shows the difference of each form of payment, asks for a reason when it does not balance, and closes the session. Only the owner sees what the drawer should hold.

| Key | What it does (inside the cash dialog) |
| --- | --- |
| F5 / F6 | Cash entry / cash exit |
| F7 | The cut, which closes the register |
| F8 | Changes the withdrawal warning (owner) |
| F2 | Confirms the form that is open |

## Returns
F4 takes back what a customer returns. Type the folio of the ticket, say how much of each line comes back and why, and the screen shows what is given back by each means before confirming. The sale never changes: the return is a record next to it ([ADR 0030](../../docs/adr/0030-devoluciones-como-registro-compensatorio.md)). The owner authorizes every return, so a cashier asks for their PIN. A sale of more than 30 days, or a product sold by length or weight, is refused unless the owner overrides it. A return can never bring back more than was sold.
## Administration
F1, for the owner only, holds what is done once or rarely. **F5** loads the products and the stock that Eleventa exports as a CSV: columns are found by name, a bad row is reported with its line and reason, loading the same file twice adds nothing, and the sample products are removed. The report gives the cost of the stock loaded, to compare with Eleventa. **F6** sets up the backups: a folder or USB and a passphrase. A consistent copy of the database is encrypted with AES-256-GCM and written every hour, and the newest 48 stay. **F7** makes one now, and **F8** prepares a restore that the register applies when it starts again, keeping the old database beside it ([ADR 0031](../../docs/adr/0031-inventario-importacion-respaldo-e-instalador.md)).

Stock is the sum of an immutable ledger (stock_movement). A completed sale and a return post their movements in the same transaction, and stock can go below zero.

Also in F1: **F2** opens the inventory of a product, with its kardex (every movement and the balance after it) and a form to write off a loss or correct a count with its reason. The movement and its entry in the append-only audit log are written in one transaction. **F3** checks the ledger against the sales and the returns. **F4** is the report of a day: sales, average ticket, returns, sales by hour and cashier, margin over the last known cost, what ran out and what is not selling ([ADR 0032](../../docs/adr/0032-ajustes-kardex-bitacora-y-reporte-del-dia.md)).

## Installer
`pnpm --filter @pos-saas/pos package` builds `dist/Caja Setup <version>.exe` with electron-builder (NSIS, per user, no administrator). Updating is running the new installer, and uninstalling never deletes the data. See [the installation guide](../../docs/instalacion.md), including the SmartScreen warning that an unsigned installer shows.
## Appearance
F9 opens the dialog where the owner sets the business name, one of six colors, one of three text sizes, and the light or dark theme. Changes show at once and stay only when saved, and Esc undoes them. The stylesheet takes everything from a few tokens, driven by three attributes on the page, and a test checks that the text of every color and theme keeps a contrast of at least 4.5:1.

## Hardware
The screen never gives orders to a device. It will ask the main process for a business operation, such as "check out this sale", and the main process decides which devices to use and in what order. That way the drawer cannot open for a sale that was not saved, whatever the screen does.

| Interface | What it does | Fake | What the fake records |
| --- | --- | --- | --- |
| `PrinterProvider` | Prints a job of raw ESC/POS bytes | `RecordingPrinter` | Every byte of every job, in order |
| `CashDrawer` | Opens the drawer | `RecordingCashDrawer` | How many times it opened |
| `ScaleProvider` | Reads a weight in thousandths of a kilogram | `ScriptedScale` | Returns the weights a test placed on it |
| `CardTerminal` | Charges a card and returns only the outcome, never card data | `ScriptedCardTerminal` | Each charge, once per idempotency key |

`createFakeHardware()` builds the four fakes with one shared log, so a test can check the order of a whole sale. Each fake can fail once on purpose (`failNextWith`), the way a printer without paper or a terminal without signal would.

`SaleCheckout` follows [ADR 0010](../../docs/adr/0010-guardar-antes-de-cobrar.md): it saves the sale as pending, charges the card if there is one, marks the sale completed, opens the drawer for cash, and prints the ticket. If the sale cannot be saved, nothing is charged. A declined card leaves the sale pending, so the cashier can try another method. Once the sale is completed, a failing drawer or printer becomes a problem to show, never an error, so the screen cannot mistake a completed sale for a failed one and charge again.

The register runs `SaleCheckout` through the bridge (`checkoutSale`). The ticket printer is real when `POS_PRINTER_SHARE` is set (`WindowsSharedPrinter`), and the cash drawer opens through that printer with an ESC/POS pulse after a cash sale is saved. Without the variable both are fakes. A USB scale would arrive with its device.

## Local database
The register keeps its data in `pos.db`, in the user data folder of the app (`%APPDATA%\@pos-saas\pos` on Windows), never in the repository. `LocalStore`, in `src/main/local-store/`, is the only code that talks to SQLite, through the `node:sqlite` module that ships with Electron ([ADR 0021](../../docs/adr/0021-sqlite-de-la-caja.md)).

- **Startup:** the main process opens the database and applies pending migrations before any window opens.
- **Durability:** WAL is required, and every commit reaches the disk before it returns (`synchronous = FULL`).
- **Migrations:** each one runs in its own transaction with the new schema version, so a failure undoes it completely. To change the schema, add an entry at the end of `MIGRATIONS`. Never edit one that has shipped.
- **After a forced close:** on Windows the shared-memory file (`-shm`) stays busy for a few seconds, so opening retries for up to 15 seconds on that exact error.
- **When it cannot open:** if a migration fails or the file comes from a newer version of the app, the register shows an error box, opens no window, and exits with code 1.

The tests never touch the real database, because each run gets a temporary user data folder.

## Sync with the core
Every sale, return, cash movement, cut, stock adjustment, and price change is also written to the `sync_outbox` table, **in the same transaction** as the change. The register never waits for the network: a sale only writes to SQLite, and a separate loop sends the outbox to the core ([ADR 0040](../../docs/adr/0040-envio-desde-la-caja-con-outbox.md)).

- **Order:** each operation gets a `device_seq` (`AUTOINCREMENT`, never reused) and a UUIDv7 `op_id`, the idempotency key. The core orders by the sequence and never by the clock.
- **Batches:** every 5 seconds the loop sends up to 100 pending operations in order to `POST /sync/push`. The contract is in [`packages/contracts`](../../packages/contracts/README.md): `sync-push-request.schema.json`, `sync-push-response.schema.json`, and shared cases.
- **Delivered means confirmed:** an operation is marked only when the core answers for that very operation (`accepted`, `duplicate`, or `quarantined`). If the connection drops halfway, everything not confirmed is sent again, and the core answers `duplicate` for what it already had, so nothing is lost or counted twice.
- **Retries:** after a failure the loop waits 5 s, 10 s, 20 s, and so on up to 1 minute, with a random part so registers do not all return at once. A success goes back to every 5 seconds.
- **Switch:** the loop only runs when `POS_SYNC_URL` points at the core, such as `https://core.example.com`. Without it the register sells the same and keeps its operations in the outbox. Sign-in for the register arrives with its enrollment (F0-15).

The tests use `FakeSyncTransport`, a core in memory that can drop the network before a batch arrives or after it was stored but before the answer comes back.

**End-to-end test without internet (E1-20, [ADR 0066](../../docs/adr/0066-prueba-de-punta-a-punta-sin-internet.md)).** `src/main/sync/offline-sync.e2e.ts` runs the real outbox, synchronizer and HTTP transport against a real core over PostgreSQL. It sells 1,000 times in cash with no network, then pushes through `FlakyNetworkProxy`, a TCP proxy that cuts one request halfway and loses the answer of a batch the core stored, and finally replays two delivered batches. `OfflineSyncEndToEndTest` in `services/core` starts the core, enrolls the register, runs this file and compares counts, sale ids and totals in cents with PostgreSQL. `pnpm test` does not include it; CI runs it in the Java job. To run it locally (Docker, Java 21 and Node 24):

```bash
bash scripts/run-offline-sync-e2e.sh
```

### Changes from the core
A second loop downloads what changed in the core: products with their prices and barcodes, and the permissions of each staff member ([ADR 0048](../../docs/adr/0048-cambios-hacia-la-caja-con-cursor.md), RF-023). It never touches a sale or the outbox.

- **Cursor:** the register keeps in `sync_pull_state` the number of the last change it applied, as text, and asks `GET /sync/pull?cursor=...&limit=200` for what came after. The same cursor always gives the same changes.
- **One transaction per page:** `ChangeApplier` writes the changes of a page and the new cursor together. If anything fails halfway, nothing stays and the cursor does not move, so the next run asks for the same page.
- **Safe to repeat:** every change is the whole state of its entity, so applying a page twice leaves the same data. A deleted product arrives as a tombstone and is removed with its barcodes.
- **Strict:** a page that does not follow the contract, or an entity kind this version does not know, is refused whole and the cursor stays. A core that is behind the register (restored from a backup) answers `409` and the register starts over from 0.
- **Pace:** every 30 seconds, with the same exponential backoff after a failure. Same switch as the push: `POS_SYNC_URL`.

- **Review notices:** when the owner resolves something this register sent that the core could not apply (a quarantined operation or a price discrepancy), the pull brings a `review_resolution` change with the decision and the reason, saved in `operation_review`. The register never deletes its own sale because of it ([ADR 0055](../../docs/adr/0055-revision-de-cuarentena-y-discrepancias.md)).

`FakePullTransport` is a core in memory that can drop the network before it answers or in the middle of the answer.

## Commands
Run them from the repository root. The first time, Electron downloads its binary, about 150 MiB.

Build and open the register:

```bash
pnpm --filter @pos-saas/pos start
```

Open it with hot reload for development:

```bash
pnpm --filter @pos-saas/pos dev
```

Type-check, and run the Vitest tests and the Playwright startup test. The startup test opens real windows for a few seconds:

```bash
pnpm --filter @pos-saas/pos typecheck
```

```bash
pnpm --filter @pos-saas/pos test
```

Measure how fast the register adds products with a catalog of 5,000. It opens the register and prints the times:

```bash
pnpm --filter @pos-saas/pos build
```

```bash
pnpm --filter @pos-saas/pos exec playwright test sale-screen -g "under 100 ms"
```

Run the crash drill. The register opens and saves test sales to a temporary database, and the terminal prints the command to kill it. After the forced close, the drill reopens the register and reports whether any confirmed sale was lost:

```bash
pnpm --filter @pos-saas/pos crash-drill
```

## Writing interface tests without timing
A test that passes by luck of timing fails on a slow CI runner. These rules keep the Vitest and Playwright tests deterministic:

- **Wait for what the person would see, never for time.** Use `findBy…`, `waitFor` with a condition, or the web-first assertions of Playwright (`expect(locator).toBeFocused()`). Do not add `setTimeout`, fixed sleeps, or retry loops (`toPass`) that press a key again until it works: a key pressed twice can act twice.
- **A key is read where the focus is.** The lookup box takes the keyboard back after a dialog closes, a moment after the dialog is gone. Before pressing a key that the sale screen reads (F3, F4, F12 and the like), wait for the lookup box to be focused. `signInWindow` already does it.
- **Key listeners on the window are layout effects.** `useWindowKeys` and the done screens listen from the moment the screen is in the page. With a passive `useEffect` the listener arrives after the paint, so a key pressed right when the screen shows is lost. `use-window-keys.test.tsx` reproduces it without `act`.
- **A first answer must not undo what the person did meanwhile.** The first `getCashStatus` used to close the cash dialog that F3 had just opened. An effect that loads data may open something, but it must not close what is already open.
- **Do not raise a timeout to hide a race.** The default of 1000 ms for `waitFor` and 5000 ms for Playwright is enough when the condition is right. If it fails only under load, find the missing wait.

To look for a flaky test, run the suite many times with the CPU busy: start busy loops (`node -e "while(true){}"`, about as many as half of the cores) and repeat `pnpm --filter @pos-saas/pos exec vitest run --project renderer`. A race that CI shows once in a hundred runs shows up in a few runs this way.

## Continuous integration
The `TypeScript` job runs these tests on Linux with a virtual display (`xvfb-run`). It also lifts the Ubuntu 24.04 restriction on user namespaces, so the tests run with the sandbox of Electron on rather than with `--no-sandbox`.
