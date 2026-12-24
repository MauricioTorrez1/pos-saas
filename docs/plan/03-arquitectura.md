# Arquitectura

Las decisiones de fondo están en [`docs/adr/`](../adr/README.md).

## 1. C4: contexto
```mermaid
flowchart TB
  owner["Dueño"] --> sys
  cashier["Cajero"] --> sys
  stock["Almacenista"] --> sys
  tech["Técnico de taller (F2)"] --> sys
  customer["Cliente final"] --> sys
  admin["Administrador del SaaS (F4)"] --> sys
  sys["Sistema de punto de venta"]
  sys --> mp["Mercado Pago: links de pago (F3)"]
  sys --> fac["Facturapi: CFDI 4.0"]
  sys --> mail["Correo transaccional"]
  sys --> meta["WhatsApp y Graph API (F3)"]
  sys --> claude["API de Claude (F5)"]
```

## 2. C4: contenedores
```mermaid
flowchart TB
  subgraph store["Tienda"]
    pos["Caja: Electron, React, TypeScript"]
    sqlite[("SQLite local")]
    hw["Lector, impresora, cajón, báscula"]
    pos --- sqlite
    pos --- hw
  end
  subgraph cloud["Nube"]
    web["Panel y tienda: Next.js"]
    core["Núcleo: Java 21, Spring Boot 4.2"]
    pg[("PostgreSQL 16 con RLS")]
    kc["Supabase Auth"]
    redis[("Redis")]
    bus["Redpanda"]
    py["Analítica: FastAPI, Polars"]
    wh[("dbt y DuckDB")]
    n8n["n8n"]
    obs["OpenTelemetry, Prometheus, Loki, Tempo, Grafana"]
  end
  pos -- "sincronización HTTPS" --> core
  web --> core
  web --> kc
  core --> kc
  core --> pg
  core --> redis
  core -- "outbox" --> bus
  bus --> py
  py --> wh
  py -- "sugerencias" --> core
  n8n <--> core
  core --> obs
  core --> sentry["Sentry"]
  pos --> sentry
```

## 3. C4: componentes del núcleo
```mermaid
flowchart LR
  api["API REST y webhooks"] --> identity & catalog & sales & payments & cash & inventory & invoicing & reporting
  syncm["sync"] --> sales & cash & catalog
  sales -- "SaleCompleted" --> inventory
  sales -- "SaleCompleted" --> cash
  sales -- "SaleCompleted" --> reporting
  payments -- "CardPaymentResolved" --> sales
  invoicing -- "InvoiceIssued" --> sales
  cash -- "CashSessionClosed" --> reporting
  outbox["Registro de publicación de eventos"] --> bus["Redpanda"]
  sales --> outbox
  invoicing --> fac["Cliente de Facturapi"]
  payments --> mp["Cliente de Mercado Pago"]
```
Cada módulo expone una API pública y publica eventos. Spring Modulith verifica en CI que nadie cruce esas fronteras.

## 4. Contratos de API (OpenAPI resumido)
Base: `https://api.<dominio>/api/v1`. El token OIDC define `tenant_id`; la caja usa credenciales de dispositivo. Las escrituras llevan `Idempotency-Key`. Los errores usan `application/problem+json`.

| Método y ruta | Uso | Respuesta | Fase |
| --- | --- | --- | --- |
| `POST /registers/enroll` | Registrar una caja | Credenciales de dispositivo | F0 |
| `GET, POST /products` | Consultar y crear productos | Página de productos | F0 |
| `PATCH /products/{id}` | Editar un producto | Producto | F0 |
| `POST /imports/catalog` | Importar un CSV | Reporte por fila | F0 |
| `POST /price-changes` | Cambio masivo de precios | Resumen | F0 |
| `POST /sync/push` | Subir lote de la caja | Estado por operación | E1 |
| `GET /sync/pull?cursor=` | Bajar cambios | Cambios y nuevo cursor | E1 |
| `GET /discrepancies` | Ver discrepancias | Lista | E1 |
| `POST /invoices` | Factura individual | Factura | E1 |
| `POST /invoices/global` | Factura global de un periodo | Factura | E1 |
| `POST /invoices/{id}/cancel` | Cancelar | Estado | E1 |
| `GET /reports/sales` | Reporte de ventas | Agregados | E1 |
| `GET /public/self-invoice/challenge`, `POST /public/self-invoice/lookup`, `POST /public/self-invoice` | Portal de autofactura sin sesión (ADR 0091) | Ticket, factura | F2 |
| `GET /public/repair-status/challenge`, `POST /public/repair-status/lookup` | Consulta pública de una reparación con folio y teléfono (ADR 0137) | Estado y fechas | F2 |

## 5. Sincronización sin internet
La venta se guarda primero en SQLite, junto con una fila en `sync_outbox`, dentro de la misma transacción.

### Push
Cada 5 segundos, o al recuperar la conexión, se envía un lote de hasta 100 operaciones en orden de `device_seq`:
```json
{
  "registerId": "0193...",
  "operations": [{
    "opId": "0193...",
    "deviceSeq": 1042,
    "type": "sale.completed",
    "schemaVersion": 1,
    "occurredAt": "2026-12-10T18:21:04Z",
    "payload": {}
  }]
}
```
La respuesta da un estado por operación: `accepted`, `duplicate` o `quarantined`. `opId` es la llave de idempotencia y tiene índice único por negocio. Una operación con formato inválido queda en cuarentena para revisión: nunca se pierde y no bloquea a las siguientes.

### Pull
La caja envía su último `cursor`, una secuencia global de cambios por negocio, y recibe hasta 500 cambios de catálogo, precios, usuarios, permisos y configuración. Los aplica y guarda el cursor en la misma transacción.

### Resolución de conflictos
| Dato | Quién manda | Ejemplo |
| --- | --- | --- |
| Venta cerrada | La caja | Se acepta aunque el precio haya cambiado; se registra discrepancia |
| Movimientos | Se suman | Dos cajas venden el último rollo: queda en -1 y se genera alerta |
| Catálogo y precios | El servidor | Reemplazan la copia local |
| Usuarios y permisos | El servidor | La baja aplica al sincronizar |
| Sesión de caja | La caja | El servidor valida y marca diferencias |
| Costo promedio | El servidor | Lo calcula en orden de recepción y corrige reportes |

### Reloj y versiones
- El orden lo da `device_seq`, no el reloj. `occurred_at` es informativo, y se marca si difiere mucho de `received_at`.
- El servidor acepta la versión actual del protocolo y la anterior, y avisa a las cajas viejas.

## 6. Tarjeta tecleada (la Entrega 2 se canceló)
La terminal Mercado Pago Point Smart 2 se queda en su modo normal (`STANDALONE`): el cajero teclea el monto, cobra y captura el folio, y la caja guarda el pago como `card_manual` (RF-016, ADR 0028). La integración por la Orders API, el webhook, los avisos por SSE, el estado `card_pending`, los reembolsos por API y la conciliación se cancelaron en el [ADR 0085](../adr/0085-cancelar-la-entrega-2.md): el dueño prefiere teclear la cantidad.

## 7. Facturapi
- **Una organización por negocio.** Su llave secreta se guarda cifrada por `tenant_id`, nunca en el repositorio. Se usa `sk_test_*` hasta tener CSD.
- **Requisitos.** [Datos fiscales, CSD y carta manifiesto](https://docs.facturapi.io/docs/getting-started/organization-onboarding/) antes de emitir en producción.
- **Factura individual.** La venta debe estar sincronizada, con claves SAT completas e IVA incluido. Se llama en un proceso con reintentos e idempotencia.
- **Factura global.** La [referencia de API](https://docs.facturapi.io/api/) documenta un objeto `global` en `POST /invoices`. Falta probarlo. La periodicidad se define con el contador.
- **Invariante.** `invoice_state` de la venta: `not_invoiced`, `individual` o `in_global`.
- **Autofactura.** Fase 2, con portal propio sobre la API, porque el producto de [e-receipts](https://www.facturapi.io/pricing) cuesta $599 al mes más $0.40 por recibo.

## 8. Multi-tenant con RLS
```sql
ALTER TABLE sale ENABLE ROW LEVEL SECURITY;
ALTER TABLE sale FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sale
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
```
- Un aspecto de Spring ejecuta `SET LOCAL app.tenant_id` al abrir cada transacción, a partir del token.
- Roles separados: `app_runtime` sin `BYPASSRLS`, `app_migrator` para Flyway y `app_admin` auditado.
- Una prueba en CI recorre `information_schema`, exige la política en cada tabla con `tenant_id` y prueba el acceso cruzado.

## 9. Motor de promociones (fase 3)
```json
{
  "id": "0193...",
  "name": "3x2 en clavo",
  "priority": 10,
  "stackable": false,
  "validFrom": "2027-05-01T00:00:00-06:00",
  "validUntil": "2027-05-31T23:59:59-06:00",
  "condition": { "==": [{ "var": "line.categoryCode" }, "nails"] },
  "action": { "type": "buy_x_get_y", "buy": 3, "pay": 2, "applyTo": "lowest_price" }
}
```
La condición se evalúa con JSON Logic en TypeScript y en Java. El reparto de la acción está escrito en ambos lenguajes y los casos compartidos están en `packages/contracts`. El servidor revalida y registra discrepancias, sin anular ventas cerradas.

## 10. Hardware
| Equipo | Interfaz | Implementación | Notas |
| --- | --- | --- | --- |
| Lector USB | Teclado HID | Campo con detección de ráfaga | Distingue escaneo de tecleo por la velocidad |
| Impresora TM-T20 | `PrinterProvider` | ESC/POS en bytes crudos hacia la cola de Windows | Se valida en cuanto llegue; un falso guarda los bytes para pruebas |
| Cajón RJ11 | `CashDrawer` | Comando `ESC p` por la impresora | Se abre después de guardar la venta |
| Báscula Rhino BAR-7 | `ScaleProvider` | `ManualScaleProvider` | Sin puerto de datos: captura manual con confirmación |
| Etiquetas | `LabelPrinter` | PDF en F0 | La 3nStar RPT001 aparece como impresora de tickets; no comprar hasta definir modelo |
| Terminal | `CardTerminal` | `ManualTerminal` (tecleada); la integrada se canceló (ADR 0085) | La tarjeta nunca toca el sistema |

```ts
/** Reads a weight in thousandths of the base unit. */
export interface ScaleProvider {
  readWeightMilli(): Promise<number>;
}
```
**Captura manual de peso.** Teclear 125 en lugar de 1.25 kg es un error caro. La caja pide confirmar cuando el peso supera un límite por producto y muestra el importe antes de agregar la línea.
