# ADR 0150: Catálogo de cuentas, pólizas automáticas por corte, balanza, estado de resultados e IVA

Estado: Aceptada · Fecha: 2026-12-25 · Concreta F5-12, F5-13 y F5-14. Se apoya en los ADR 0011 (precisión monetaria), 0023 (IVA por línea), 0035 (RLS), 0036 (outbox), 0049 (costo promedio), 0072 (estado de resultados de la caja), 0094 (cuentas por pagar), 0097 (cuentas de clientes), 0112 (revisión de cortes) y 0146 (permisos solo del dueño).

> **Para la contadora o el contador.** La tabla de la sección 4 dice qué cuenta se carga y cuál se abona en cada póliza automática. Es lo que hay que revisar antes de usar estos números para declarar. Cualquier cambio a esa tabla se hace con un ADR nuevo.

## Contexto
El negocio ya registra ventas, devoluciones, cobros, cortes, compras y pagos a proveedores, pero su contadora vuelve a capturar todo a mano. La Fase 5 pide:
- **F5-12:** un catálogo de cuentas por negocio ligado al **código agrupador del SAT** y una **póliza automática por cada corte**, cuadrada al centavo e inmutable.
- **F5-13:** **balanza de comprobación** y **estado de resultados** de un periodo, calculados desde las pólizas.
- **F5-14:** el **IVA** del periodo (trasladado y acreditable) y un **archivo** que la contadora pueda importar.

La caja ya tiene un estado de resultados para el dueño (ADR 0072). Ese se queda: es para alguien que no es contador, sale de los datos de la caja e incluye gastos que no suben al núcleo. El de este ADR es **contable**: sale solo del diario, así que cuadra con la balanza y con lo que se exporta. No se duplica la lógica de la caja; los dos miden cosas distintas y la pantalla lo dice.

## Decisiones

### 1. Un módulo nuevo: `core/accounting`
Módulo de Spring Modulith que **solo lee** las tablas de ventas, caja, clientes y compras (como lo hace `alerts`) y escribe sus propias tablas. Pide el costo de cada renglón vendido al módulo de inventario por una API pública nueva (`InventoryValuation.unitCostOfSaleLines`), que repite el mismo cálculo del costo promedio (ADR 0049); no hay una segunda fórmula de costo.

### 2. Catálogo de cuentas por negocio
- Tabla `ledger_account` con `tenant_id` y RLS forzada: número de cuenta (`NumCta`), nombre, **código agrupador** (`sat_code`), nivel (1 = cuenta de mayor, 2 = subcuenta), cuenta padre, tipo y naturaleza (deudora `D` o acreedora `A`), si está activa y una **llave del sistema** (`system_key`) para las cuentas que usan las pólizas automáticas.
- El catálogo inicial se siembra la primera vez que el negocio usa contabilidad (sección 4). Sus números son el mismo código agrupador, que es lo más fácil de leer para la contadora.
- Solo se capturan movimientos en **subcuentas** (nivel 2). Las de mayor suman a sus subcuentas en la balanza y en el XML.
- El dueño puede **agregar** subcuentas (por ejemplo «Renta del local», con código 601.xx) y **cambiar el nombre** o **desactivar** una. El tipo y la naturaleza se **deducen del código agrupador**, no se capturan: 1xx activo, 2xx pasivo, 3xx capital, 401 ingresos, 402 devoluciones sobre ingresos, 5xx costo, 6xx gasto, 701 gasto financiero, 702 producto financiero, 703 otros gastos, 704 otros productos. Las 8xx (cuentas de orden) no se aceptan.
- El código agrupador debe existir en la lista oficial: `resources/sat/codigo_agrupador.csv`, extraída del **Anexo 24 de la RMF 2024** (DOF 22-01-2024) con `pdftotext`, niveles 1 y 2. El panel la ofrece en un buscador.
- Una cuenta con pólizas no se borra; desactivarla solo impide usarla en pólizas nuevas.

### 3. Diario inmutable y cuadrado por la base de datos
- `journal_entry` (la póliza) y `journal_line` (sus movimientos), con `tenant_id` y RLS forzada. Cada renglón tiene **un solo lado**: cargo o abono en centavos enteros mayores que cero.
- **Cuadre garantizado por PostgreSQL:** un disparador diferido (`CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED`) revisa al confirmar la transacción que la suma de cargos sea igual a la de abonos en cada póliza tocada. Una póliza descuadrada no se puede guardar, aunque el código tenga un error.
- **Solo agregar:** disparadores rechazan `UPDATE` y `DELETE` en ambas tablas (función `reject_modification` de V5). Una corrección es otra póliza: la **reversión** copia la póliza con cargos y abonos invertidos y guarda `reverses_entry_id`; cada póliza se revierte una vez como máximo.
- Folio consecutivo por negocio (`number`). Se asigna bajo un candado por negocio (`pg_advisory_xact_lock`), igual que la generación.
- Tipo de póliza del SAT: **Ingresos** (cortes y cobros a clientes), **Egresos** (pagos a proveedores) y **Diario** (compras, revisiones de corte, reversiones y las manuales que el dueño elija).
- **Idempotencia:** `UNIQUE (tenant_id, source_type, source_id)` para las automáticas. Generar dos veces, o desde dos hilos a la vez, guarda una sola póliza por origen.

### 4. Qué genera cada póliza automática
Fecha de la póliza: el **día de negocio** de la sesión de caja (o el día local de `America/Mexico_City` del hecho, cuando no hay sesión). Todos los montos en centavos; la regla de redondeo es mitad hacia arriba.

Catálogo sembrado y su uso (nivel 2; entre paréntesis el número de cuenta = código agrupador):

| Llave | Cuenta | Para qué |
|---|---|---|
| `cash` | Caja y efectivo (101.01) | Efectivo de ventas, devoluciones, cobros, retiros y diferencias del corte |
| `bank` | Bancos nacionales (102.01) | Transferencias y tarjeta (la comisión del banco no se conoce por venta; ver consecuencias) |
| `customers` | Clientes nacionales (105.01) | Ventas a cuenta del cliente y sus cobros |
| `cash_clearing` | Movimientos de caja por aclarar (107.05 Otros deudores diversos) | Entradas y retiros de la caja que no dicen qué fueron |
| `inventory` | Inventario (115.01) | Costo de lo vendido y de lo comprado |
| `vat_creditable_paid` | IVA acreditable pagado (118.01) | IVA de compras ya pagadas |
| `vat_creditable_pending` | IVA pendiente de pago (119.01) | IVA de compras aún no pagadas |
| `suppliers` | Proveedores nacionales (201.01) | Compras recibidas y sus pagos |
| `customer_advances` | Anticipo de cliente nacional (206.01) | Ventas pagadas con un apartado |
| `vat_collected` | IVA trasladado cobrado (208.01) | IVA de lo cobrado |
| `vat_uncollected` | IVA trasladado no cobrado (209.01) | IVA de ventas a cuenta del cliente |
| `sales_16` / `sales_8` / `sales_0` / `sales_exempt` | Ventas gravadas a la tasa general (401.01), en zona fronteriza norte al 8 % (401.39), al 0 % (401.04) y exentas (401.07) | Base (sin IVA) de cada renglón vendido, por su tasa |
| `returns_16` / `returns_8` / `returns_0` / `returns_exempt` | Devoluciones sobre ventas a la tasa general (402.01), zona fronteriza norte (402.05), al 0 % (402.02) y exentas (402.03) | Base de lo devuelto |
| `loyalty_points` | Bonificaciones por puntos de lealtad (402.01) | Parte de una venta pagada con puntos |
| `cost_of_sales` | Costo de venta (501.01) | Costo promedio de lo vendido |
| `general_expenses` | Otros gastos generales (601.84) | Solo pólizas manuales |
| `bank_fees` | Comisiones bancarias (701.10) | Solo pólizas manuales |
| `cash_shortage` | Faltantes de caja (703.21 Otros gastos) | Corte con menos de lo esperado |
| `cash_overage` | Sobrantes de caja (704.23 Otros productos) | Corte con más de lo esperado |

**Póliza de corte (Ingresos), una por corte.** Lee lo de la sesión que el corte cerró:

| Hecho | Cargo | Abono |
|---|---|---|
| Venta, por forma de pago | Caja (efectivo), Bancos (transferencia y tarjeta), Clientes (a cuenta), Anticipo de cliente (apartado), Bonificaciones por puntos (puntos) | — |
| Venta, base por tasa | — | Ventas 16 %, 8 %, 0 % o exentas: suma de la base de cada renglón |
| Venta, IVA | — | IVA trasladado **no cobrado** por la parte pagada a cuenta del cliente (IVA × pagado a cuenta ÷ total, por venta); IVA trasladado **cobrado** por el resto |
| Devolución, base por tasa | Devoluciones 16 %, 8 %, 0 % o exentas: lo reembolsado menos su IVA (IVA del renglón × reembolso ÷ total del renglón) | — |
| Devolución, IVA | IVA trasladado no cobrado por la parte devuelta a cuenta del cliente; cobrado por el resto | — |
| Devolución, por forma de reembolso | — | Caja, Bancos, Clientes, Anticipo o Bonificaciones |
| Cobro a cuenta de un cliente en la sesión | Caja o Bancos | Clientes |
| Ese mismo cobro, IVA | IVA trasladado no cobrado | IVA trasladado cobrado: cobro × (saldo de IVA no cobrado ÷ saldo de Clientes) en ese momento, sin pasar del saldo |
| Retiro de la caja (no pago a proveedor) | Movimientos de caja por aclarar | Caja |
| Entrada a la caja | Caja | Movimientos de caja por aclarar |
| Faltante en el corte (contado < esperado) | Faltantes de caja | Caja (efectivo) o Bancos (tarjeta, transferencia) |
| Sobrante en el corte (contado > esperado) | Caja o Bancos | Sobrantes de caja |
| Costo de lo vendido menos lo devuelto | Costo de venta | Inventario |

Notas de la póliza de corte:
- **Cuadra por construcción:** el núcleo ya rechaza una venta cuyos pagos no suman su total o cuyos renglones no suman base + IVA, y una devolución cuyos reembolsos no suman lo devuelto. Aun así, el disparador de la sección 3 es la última palabra.
- **El fondo inicial no se registra:** ese efectivo ya estaba en Caja.
- **Retiros de pago a proveedor** (`supplier_payment.cash_movement_id`) no van a «por aclarar»: los registra la póliza de pago (abajo).
- **Costo desconocido:** un renglón sin costo (producto sin costo capturado o «Varios») no entra al costo de venta; la póliza dice cuántos renglones quedaron sin costo, como lo hace el estado de resultados de la caja (ADR 0072).
- Un corte sin ningún movimiento genera una póliza sin renglones, para que quede constancia y no se vuelva a revisar.

**Revisión de un corte (Diario).** Por cada `cash_cut_revision` (ADR 0112): se revierte la diferencia que tenía el conteo anterior y se registra la del conteo nuevo, con las mismas cuentas de faltantes y sobrantes. La póliza del corte original nunca cambia.

**Cobro a cuenta sin sesión de caja (Ingresos).** Los mismos renglones del cobro en la tabla de arriba, en su propia póliza.

**Compra recibida (Diario), una por recepción.** Cargo a Inventario por el total sin IVA de la recepción; cargo a IVA pendiente de pago por la diferencia entre lo que quedó por pagar al proveedor (con IVA, ADR 0094) y ese total, si es positiva; abono a Proveedores por la suma.

**Pago a proveedor (Egresos).** Cargo a Proveedores, abono a Caja (efectivo) o Bancos (transferencia). Y el IVA se vuelve acreditable al pagarse (flujo de efectivo): cargo a IVA acreditable pagado y abono a IVA pendiente de pago por pago × IVA de la compra ÷ total por pagar; el pago que liquida la compra mueve el resto exacto, para que no queden centavos colgados.

**Cuándo se generan.** Después de cada sincronización con datos (`RegisterDataReceived`) y de cada corte guardado (`CashCutRecorded`, que espera en el outbox hasta que la póliza existe), en su propio hilo y transacción. El dueño también puede oprimir «Generar pólizas pendientes»; así se generan las de cortes anteriores a esta versión. La generación busca todo lo que aún no tiene póliza, en orden de fecha, bajo el candado del negocio.

### 5. Pólizas manuales y reversiones
- El dueño captura una póliza con fecha (no futura), tipo, concepto y al menos dos renglones en subcuentas activas; el núcleo rechaza una descuadrada antes de que llegue al disparador, con un mensaje claro. Así se registran la renta, la luz, las comisiones del banco o la reclasificación de «Movimientos de caja por aclarar».
- «Revertir» pide un motivo y crea la póliza contraria con la fecha de hoy. Revertir la póliza de un corte **no** la vuelve a generar (el origen ya tiene póliza); la corrección se captura como póliza manual.
- Cada póliza manual y cada reversión van a `audit_log` (`journal_entry.recorded`, `journal_entry.reversed`).

### 6. Balanza de comprobación (F5-13)
Para un rango de días: por cada subcuenta con saldo o movimientos, **saldo inicial** (todo lo anterior al primer día), **cargos**, **abonos** y **saldo final**; las cuentas de mayor suman a sus subcuentas. El saldo se expresa según la naturaleza de la cuenta (deudora: cargos − abonos; acreedora: abonos − cargos), así que un saldo negativo salta a la vista. La suma de cargos es igual a la de abonos, y la pantalla lo muestra.

### 7. Estado de resultados contable (F5-13)
Del diario, por tipo de cuenta: ingresos − devoluciones = **ventas netas**; − costo de venta = **utilidad bruta**; − gastos generales = **utilidad de operación**; ± gastos y productos financieros; ± otros gastos y productos = **utilidad antes de impuestos**. Cada renglón con su detalle por cuenta y su porcentaje de las ventas netas en puntos base («sin datos» si no hay ventas netas). Aviso permanente: el de la caja (ADR 0072) puede diferir porque incluye gastos que la caja no sube al núcleo; para que coincidan, esos gastos se capturan aquí como pólizas manuales.

### 8. IVA del periodo (F5-14)
Del diario, para un rango de días:
- **Bases** de ventas netas de devoluciones por tasa (16 %, 8 %, 0 %, exentas), según el código agrupador de cada cuenta (401.01/402.01, 401.39/402.05, 401.04/402.02, 401.07/402.03).
- **IVA trasladado cobrado** (208.01) y **no cobrado** (209.01) del periodo, y el saldo no cobrado al final.
- **IVA acreditable pagado** (118.01) y **pendiente de pago** (119.01).
- **IVA a cargo** = trasladado cobrado − acreditable pagado; si es negativo, **saldo a favor**.
Es un papel de trabajo para la contadora, no la declaración: no considera retenciones, IVA de importación ni proporciones de acreditamiento.

### 9. Exportación
- **CSV** (UTF-8 con BOM para que Excel lo abra bien, separado por comas, montos en pesos con dos decimales y punto): pólizas con sus renglones, balanza e IVA. Es lo que cualquier sistema contable (CONTPAQi, Aspel COI, hojas de cálculo) puede importar con un mapeo de columnas.
- **XML del SAT, versión 1.3 (Anexo 24):** **catálogo de cuentas** (`CatalogoCuentas`, con `CodAgrup`, `NumCta`, `Desc`, `SubCtaDe`, `Nivel` y `Natur`) y **balanza de comprobación** (`BalanzaComprobacion`, `TipoEnvio` normal `N` o complementaria `C` con `FechaModBal`) de un mes. Necesitan el **RFC** del negocio, que el dueño guarda en «Exportar» (tabla `accounting_setting`).
- Los XML **no se sellan** (los atributos `Sello`, `noCertificado` y `Certificado` son opcionales) ni se envían: la contadora los valida con el esquema del SAT, los firma con su e.firma y los envía por el buzón tributario. El sistema nunca guarda la e.firma.
- No se genera el XML de **pólizas del periodo**: el SAT solo lo pide en una revisión, y el CSV tiene los mismos datos.
- Se descartó **XLSX**: el núcleo solo tiene un lector de Excel (fastexcel-reader); agregar un escritor por tres hojas no se justifica cuando el CSV se abre en Excel.

### 10. Permiso y panel
- Permiso nuevo **`accounting.manage`**, solo del dueño (se agrega a `OWNER_ONLY`, `docs/permisos.md` y el catálogo de permisos del panel). Los números del negocio completo y la posibilidad de crear pólizas no son para otro rol.
- Panel `/accounting` (solo el dueño): Pólizas (lista por periodo, detalle, revertir, nueva póliza manual, generar pendientes), Catálogo, Balanza, Estado de resultados, IVA y Exportar (RFC y descargas). Las descargas pasan por manejadores del panel, para que el token nunca llegue al navegador.

### 11. Base de datos
`V49__create_accounting.sql`: `ledger_account`, `journal_entry`, `journal_line` y `accounting_setting`, todas con `tenant_id`, RLS forzada e ids UUIDv7. Nada existente cambia. No hay migración local en la caja ni cambio de contrato.

## Consecuencias
- La contadora recibe cada mes pólizas, balanza e IVA sin recapturar, y los XML de catálogo y balanza listos para firmar.
- **Lo que no entra solo todavía:** los gastos de la caja (ADR 0072, no suben al núcleo), los cobros de reparaciones (ADR 0132), los depósitos de apartados y las comisiones de tarjeta. Se capturan como pólizas manuales; las entradas y retiros de caja quedan en «Movimientos de caja por aclarar» para reclasificarse.
- Bancos recibe la tarjeta por el total cobrado; la comisión llega con el estado de cuenta y se registra como póliza manual a Comisiones bancarias (como en el ADR 0072).
- El traslado de IVA no cobrado a cobrado al recibir un abono usa la proporción del saldo del negocio, no la de cada venta: es exacto si todas las ventas a cuenta tienen la misma tasa y una aproximación si se mezclan tasas. La contadora puede ajustarlo con una póliza manual.
- La póliza de un corte no cambia si una venta de esa sesión llega después del corte (no debería pasar: la caja sube en orden); el aviso queda en la bitácora del ADR como pendiente.
- Una sesión de caja que nunca se cortó no genera póliza.

## Alternativas descartadas
- **Calcular balanza y estado de resultados directo de las ventas, sin diario:** no deja capturar ajustes, no cuadra con lo exportado y no se puede revisar renglón por renglón.
- **Una póliza por venta:** miles de pólizas al mes; el corte es la unidad que la tienda ya revisa y la que pidió el dueño.
- **Corregir pólizas con `UPDATE`:** pierde el rastro; la contabilidad se corrige con contrapartidas.
- **Validar el cuadre solo en Java:** un error de código dejaría pólizas descuadradas; el disparador diferido lo impide siempre.
- **Pedir tipo y naturaleza al crear una cuenta:** se deducen del código agrupador; preguntarlo solo abre la puerta a errores.
