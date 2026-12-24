# ADR 0132: Órdenes de reparación, su folio y sus estados

Estado: Aceptada · Fecha: 2026-12-24 · Concreta F2-17 y F2-19. Amplía el ADR 0126 (folio local con el prefijo del negocio), el ADR 0040 (cola de sincronización) y el diagrama 8 de `docs/diagramas.md`.

## Contexto
La tienda tiene taller: los clientes dejan taladros, esmeriles, licuadoras o celulares para reparar. Hoy eso se anota en una libreta y el cliente se lleva un papelito sin número. La especificación pide «recepción con fotos y folio; diagnóstico; cotización aprobada por WhatsApp; refacciones descontadas del inventario; estados con aviso automático; garantía» (RF-052, fase 2). Este ADR cubre solo el primer tramo:

- **F2-17**: un equipo recibido obtiene un folio y el cliente se lleva un comprobante impreso.
- **F2-19**: la orden avanza por estados y solo se permiten las transiciones válidas.

Las fotos (F2-18), WhatsApp (F2-20, F2-21), las refacciones (F2-22), el cobro y la garantía (F2-23) y la consulta pública (F2-24) vienen después y se apoyan en lo que aquí se decide.

## Opciones
**Dónde nace la orden**
1. **En el núcleo, desde un panel web.** El folio sería único por construcción, pero sin internet no se puede recibir un equipo, y quien recibe está en el mostrador, frente a la caja.
2. **En la caja, sin internet, y se sube al núcleo como las demás operaciones.** Igual que las ventas: UUIDv7, llave de idempotencia (`opId`) y la cola de la caja (ADR 0040).

**El folio**
1. **Un número corrido de la caja (`R-000123`).** Dos cajas darían el mismo, y no dice de qué negocio es cuando el SaaS tenga varios.
2. **El mismo formato de la tarjeta (`TLAPC10000001`).** Chocaría con la serie de las tarjetas y es difícil de dictar por teléfono.
3. **El prefijo del negocio + una `R` de reparación + la caja + un contador propio, con guiones: `TLAP-RC1-00001`.**

**Los estados**
1. **Un texto libre o una lista sin reglas.** Cualquiera podría marcar «Entregado» una orden que ni se diagnosticó.
2. **Una máquina de estados explícita, la misma en la caja y en el núcleo**, con la tabla de transiciones en un solo lugar de cada lado y probada.

**El anticipo**
1. **Un pago propio de la reparación, como los abonos de un apartado.** Pide cambiar el corte, el reporte del corte y el núcleo.
2. **Una entrada de efectivo de la caja** (`cash_movement.recorded`, tipo `in`) con el motivo «Anticipo de reparación TLAP-RC1-00001», escrita en la misma transacción que la orden.

## Decisión
- **Opción 2, opción 3, opción 2 y opción 2.**

### Dónde vive
- La orden se crea en la caja, también sin internet, y se guarda en SQLite (migración local **45**): `repair_order` con los datos de la recepción y `repair_status_change` con cada cambio de estado, ambas de solo agregar (triggers que rechazan `UPDATE` y `DELETE`). El estado actual es el del último cambio, o `received` si no hay ninguno; nunca una columna que se sobrescribe.
- Cada recepción encola `repair_order.received` y cada cambio `repair_order.status_changed` en la misma transacción que los guarda. El núcleo los guarda una vez por `opId` (la llave de idempotencia de siempre) y, además, por su propia llave: la orden por `orderId` y el cambio por `changeId`.
- Núcleo, migración **V37** (la V36 es de la sesión de seguridad): `repair_order` y `repair_status_change` con `tenant_id`, Row-Level Security forzada, la política de aislamiento de siempre, triggers de solo agregar y sin `UPDATE`/`DELETE` para `pos_app`. El folio es único por negocio.
- El núcleo **no reenvía** las órdenes a las otras cajas todavía: la tienda tiene una sola. Cuando haya dos, se agrega la entidad `repair_order` al *feed* (ADR 0048).

### El folio
- **Formato:** 14 caracteres, `PPPP-RRR-NNNNN`. Ejemplo en la tienda: **`TLAP-RC1-00001`** = `TLAP` (negocio) + `R` (serie de reparaciones) + `C1` (caja) + `00001` (primera reparación de esa caja).
  - `PPPP` es **el mismo prefijo del folio de tarjeta** (`register_setting.card_folio_prefix`, ADR 0126): uno solo por negocio, que el dueño cambia en Ajustes.
  - `R` + `RR`: la letra de la serie y los dos caracteres de la caja que ya usa la tarjeta (`C1`, o el provisional `T1` antes de conectar la caja).
  - `NNNNN`: el contador de reparaciones de la caja, el mayor que ya dio más uno, leído dentro de la transacción que guarda la orden. No se reinicia al cambiar el prefijo ni al conectar la caja. Alcanza para 99,999 órdenes por caja.
- **Nunca choca con otra serie:** el folio de tarjeta son 13 letras y dígitos sin guiones (`^[A-Z0-9]{6}[0-9]{7}$`) y el de venta es `T1-000123`; el de reparación lleva dos guiones y la `R` (`^[A-Z0-9]{4}-R[A-Z0-9]{2}-[0-9]{5}$`). El `CHECK` de SQLite y el patrón del contrato lo hacen cumplir.
- Se busca escribiendo el folio completo, solo el número (`1` encuentra `…-00001`), el nombre o el teléfono del cliente.
- **Para F2-24:** el folio se puede adivinar (es un contador), así que la consulta pública deberá pedir también los últimos dígitos del teléfono.

### Los estados (F2-19)
Los nombres de código van en inglés y la pantalla los muestra en español:

| Código | En pantalla | Puede pasar a |
| --- | --- | --- |
| `received` | Recibido | `diagnosing`, `returned`, `cancelled` |
| `diagnosing` | En diagnóstico | `quoted`, `returned` |
| `quoted` | Cotizado | `in_repair` (el cliente aprueba), `returned` (no aprueba) |
| `in_repair` | En reparación | `waiting_part`, `ready` |
| `waiting_part` | Esperando refacción | `in_repair` |
| `ready` | Listo | `delivered` |
| `delivered` | Entregado | — (final) |
| `returned` | Devuelto sin reparar | — (final) |
| `cancelled` | Cancelado | — (final) |

```mermaid
stateDiagram-v2
  [*] --> received
  received --> diagnosing
  received --> returned
  received --> cancelled: error de captura
  diagnosing --> quoted: con presupuesto
  diagnosing --> returned
  quoted --> in_repair: el cliente aprueba
  quoted --> returned: no aprueba
  in_repair --> waiting_part: falta pieza
  waiting_part --> in_repair: llega la pieza
  in_repair --> ready
  ready --> delivered
  delivered --> [*]
  returned --> [*]
  cancelled --> [*]
```

- Sigue el diagrama 8 de `docs/diagramas.md`, más **Cancelado** para una orden capturada por error, que solo sale de `received`.
- Pasar a `quoted` exige el presupuesto en centavos (`estimateCents`); los demás cambios no lo llevan. Cualquier cambio puede llevar una nota de hasta 500 caracteres.
- **Una transición inválida se rechaza y queda escrita:** en la caja, `RepairBook` responde `invalid` con el motivo en español y anota `repair.transition_denied` en la bitácora; en el núcleo, el cambio cuyo `fromStatus` no es el estado guardado, o cuya transición no está en la tabla, va a cuarentena con el motivo (ADR 0040), para que el dueño lo revise en E1-19.
- Cada cambio lleva el estado de donde sale (`fromStatus`), así el núcleo detecta un cambio que se adelantó o se repitió con otro id.
- **Cancelar** pide el PIN del dueño a una cajera (`OwnerGate`, ADR 0047) y devuelve el anticipo en efectivo como salida de la caja abierta.

### Datos del cliente y del equipo
- **Obligatorios:** nombre del cliente (hasta 120), teléfono (de 10 a 15 dígitos, se guardan solo los dígitos), el equipo («Taladro Truper 1/2"», hasta 120) y la falla que reporta el cliente (hasta 500).
- **Opcionales:** cliente registrado (`customerId`, F2-04), número de serie (hasta 60), accesorios que deja (hasta 200), estado en que llega (rayones, golpes; hasta 500), presupuesto estimado y anticipo.
- **Dinero en centavos enteros:** `estimateCents` (opcional) y `depositCents` (cero o más, nunca mayor que el presupuesto si lo hay).
- **El anticipo es solo en efectivo** y entra a la caja abierta como una entrada (`in`) con el motivo «Anticipo de reparación TLAP-RC1-00001». Así cuenta en el corte y viaja al núcleo con lo que ya existe, sin tocar el corte. Con anticipo y la caja cerrada, la caja responde «Abre la caja para recibir el anticipo». Tarjeta y transferencia llegan con el cobro de F2-23.
- **Hasta F2-23**, al entregar se cobra el resto en una venta normal; el comprobante de recepción imprime el anticipo para descontarlo.

### Comprobante
- Se imprime en la impresora de tickets con el diseño del dueño, al crear la orden y cuando se pida de nuevo («REIMPRESIÓN»): nombre del negocio, «ORDEN DE REPARACIÓN», el folio en grande, fecha, cliente y teléfono, equipo, serie, accesorios, falla, estado en que llega, presupuesto y anticipo, y al pie «Conserve este comprobante para recoger su equipo».

### Dónde se usa en la caja
- Menú **Venta → Reparaciones**, con la tecla **`Ctrl+F1`** (las de función solas y con Mayús ya están ocupadas). Un mapa de teclas guardado antes recibe esta tecla sin perder las que el dueño eligió (`keymapFromSaved`).

## Consecuencias
- Recibir un equipo funciona igual con o sin internet, y el folio no se repite entre cajas mientras sus códigos difieran en los dos últimos caracteres (la misma restricción del ADR 0126).
- **Orden de despliegue:** el núcleo con V37 y el contrato nuevo debe estar en producción **antes** de instalar la caja que manda `repair_order.*`; el núcleo viejo los rechaza porque no conoce el tipo. Mientras tanto se quedan en la cola de la caja y suben solos al actualizar el núcleo; nada se pierde.
- La migración V37 dispara el *workflow* Deploy, que el dueño aprueba.
- **V36 antes que V37:** Flyway no aplica una versión menor que la última aplicada, así que este cambio se fusiona después de la V36 de seguridad (SEC-01). Si se invirtiera, el núcleo no arrancaría al ver la V36 pendiente.
- Como las tablas son de solo agregar, corregir un dato de la recepción (un teléfono mal escrito) no es posible todavía; se cancela y se captura de nuevo. Editar llegará con F2-20, cuando el teléfono importe para WhatsApp.
- F2-22 descontará refacciones desde `in_repair`; F2-23 cobrará al pasar a `delivered` y registrará la garantía; F2-20 enviará el aviso en `quoted` y `ready`.

## Alternativas descartadas
- **Guardar el estado como columna que se actualiza:** pierde quién y cuándo, y dos cajas pisarían sus cambios.
- **Un prefijo propio de reparaciones en Ajustes:** el dueño pidió una sola nomenclatura del negocio; dos prefijos se desincronizarían.
