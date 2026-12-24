# ADR 0138: Cobro con tarjeta o transferencia y reclamo de garantía de las reparaciones

Estado: Aceptada · Fecha: 2026-12-24 · Concreta F2-23b y F2-25. Amplía el ADR 0135 (entrega, cobro y garantía), el ADR 0126 (folio local de tarjeta) y el ADR 0127 (teclas E, T y S).

## Contexto
Con F2-23 la entrega de una reparación cobra el saldo (total − anticipo) solo en efectivo, como una entrada de caja. En la tienda hay clientes que pagan la reparación con tarjeta en la terminal o por SPEI, y la cajera tiene que inventarse una venta suelta para cobrarlo. Además, cuando un cliente regresa con el mismo taladro a los 20 días, nadie revisa si la garantía sigue vigente: se recibe como una orden nueva y se le cobra otra vez, o se le regala sin que nadie lo apruebe.

Las reglas que no se rompen: el dinero va en centavos enteros, cada operación de red lleva UUIDv7 y llave de idempotencia, la caja vende en efectivo sin internet y los datos de la tarjeta nunca entran al sistema.

## Opciones
**Cómo se cobra el saldo con tarjeta o transferencia (F2-23b)**
1. **Convertir la entrega en una venta del mostrador** con una línea de servicio. Daría factura, pero sería un segundo flujo para lo mismo (la entrega en efectivo del ADR 0135 no es venta), el estado de resultados contaría unas reparaciones sí y otras no, y la orden y la venta tendrían que escribirse en la misma transacción desde dos libros.
2. **Pagos de la entrega en una tabla propia de solo agregar, `repair_payment`**, uno por forma de pago (efectivo, tarjeta tecleada en la terminal o transferencia), con el mismo formulario de cobro de la venta. El efectivo sigue entrando como entrada de caja (ADR 0135); la tarjeta y la transferencia no tocan el cajón, pero el corte las espera por su forma de pago, igual que los abonos y los apartados.

**Qué folio lleva la tarjeta**
1. **Uno propio de las reparaciones.** Dos series de folios de tarjeta harían confusos los vouchers del día.
2. **El mismo folio local `TLAP…` de las ventas (ADR 0126)**, del mismo contador de la caja.

**Cómo se reclama una garantía (F2-25)**
1. **Reabrir la orden entregada** (de `delivered` a `received`). Rompe la máquina de estados del ADR 0132, que dice que una orden entregada ya no cambia, y mezcla dos reparaciones en un mismo historial y un mismo cobro.
2. **Una orden nueva ligada a la original**, con su propio folio, sin anticipo, que se entrega sin cobro. La original queda como estaba y la nueva dice de cuál es garantía.

**Qué pasa con una garantía vencida**
1. **Se rechaza siempre.** El dueño a veces quiere atender a un buen cliente aunque se haya pasado unos días.
2. **Se rechaza con un mensaje claro y el PIN del dueño la abre de todos modos**, con la autorización en la bitácora y en la orden.

## Decisión
**Opción 2 en las cuatro preguntas.**

### Cobro con tarjeta o transferencia (F2-23b)
- **Dos pasos en la entrega.** El primero es el de F2-23: total, garantía y nota. Si hay saldo, «Continuar al cobro» abre el **mismo formulario de cobro de la venta** (`PaymentForm`): Efectivo elegido con el saldo, las teclas `E`, `T` y `S` (ADR 0127), «Paga con» para el cambio, pago mixto, F2 «Cobrar y entregar» y Esc para regresar al primer paso. Sin crédito ni puntos. Sin saldo (el anticipo lo cubrió) no hay segundo paso.
- **Tarjeta**: pide el folio de la terminal y rechaza 13 dígitos seguidos (ADR 0028); recibe el folio local de la caja (`TLAPC10000001`) del mismo contador que las ventas, que ahora lee el mayor de `payment` y de `repair_payment`. La pantalla lo muestra antes de cobrar para teclearlo en la terminal.
- **Transferencia**: pide la referencia.
- **Siempre con la caja abierta** cuando hay saldo, aunque se pague con tarjeta: el corte de esa sesión es el que espera el voucher.
- **Dónde queda**: migración local **47**, núcleo **V41**.
  - `repair_payment` (solo agregar): la entrega, la sesión de caja, la forma de pago, el importe, la referencia, el folio local y, en efectivo, la entrada de caja. La suma de los pagos es el saldo.
  - En `repair_delivery`, la regla «hay saldo si y solo si hay entrada de caja» pasa a «la entrada de caja solo existe si hay saldo», porque un saldo pagado con tarjeta no trae entrada de caja. En la caja esto reconstruye la tabla `repair_delivery` (SQLite no quita un `CHECK`), con sus filas y sus *triggers*.
- **Corte**: la tarjeta y la transferencia de las entregas suman a lo esperado en tarjeta y en transferencia de la sesión; el efectivo ya contaba como entrada.
- **Al núcleo** viaja en el mismo objeto `delivery` con una lista **opcional** `payments` (`paymentId`, `method`, `amountCents`, `reference`, `localFolio`, `cashMovementId`). El núcleo revisa que sumen el saldo, que solo el pago en efectivo traiga entrada de caja y que sea la misma de la entrega; si no, cuarentena. Una caja 0.2.41 sin `payments` sigue entrando con la regla de antes (saldo con entrada de caja).
- **Comprobante de entrega**: debajo de «Cobrado» lista cada forma de pago, y la tarjeta con «Folio local TLAPC10000001».
- **Sin factura desde la entrega**: como en el ADR 0135, el cobro de una reparación no es una venta.

### Reclamo de garantía (F2-25)
- En la lista de reparaciones (Todas) se busca la orden original por folio, número, nombre o teléfono, como siempre. En una orden **«Entregado»** sale **«Reclamar garantía»**.
- La caja revisa la garantía con el día de hoy y el último día guardado por F2-23 (`warrantyUntil`, que cubre ese día completo):
  - **Vigente**: pide la falla que reporta el cliente y cómo llega el equipo, y abre una **orden nueva** con el siguiente folio, los mismos datos del cliente y del equipo, **sin anticipo** y con `warrantyOfOrderId` = la original.
  - **Vencida o sin garantía**: «La garantía de TLAP-RC1-00001 venció el 23 ene 2027.» (o «se entregó sin garantía»). El dueño la abre de todos modos con su PIN (una cajera lo teclea; el dueño en sesión solo confirma). Queda `repair.warranty_override` en la bitácora y `warrantyAuthorizedBy` en la orden; un PIN equivocado queda como `repair.warranty_override_denied`.
  - Una orden original con un reclamo todavía abierto no acepta otro: «Ya hay un reclamo abierto: TLAP-RC1-00004».
- **La orden de garantía** sigue los mismos estados y puede llevar refacciones (bajan el inventario, el negocio las absorbe). Su **entrega no cobra**: el total es 0 y el formulario lo muestra fijo con «Garantía de TLAP-RC1-00001: sin cobro»; la caja y el núcleo rechazan otro total. Se puede dar garantía a la reparación de garantía.
- La orden y su comprobante dicen «Garantía de TLAP-RC1-00001»; la original no cambia.
- **Al núcleo** viaja como el mismo `repair_order.received` con un objeto **opcional** `warrantyOf` (`orderId`, `authorizedBy`). El núcleo revisa que la original exista, que esté entregada, que el reclamo no traiga anticipo y, al entregarlo, que el total sea 0. No vuelve a revisar la fecha: la caja decide con su reloj y, si se vence, con el PIN del dueño, que queda guardado.
- Columnas nuevas en `repair_order` (caja y núcleo): `warranty_of_order_id` y `warranty_authorized_by`.

## Consecuencias
- **Orden de despliegue:** el núcleo con V41 y el contrato nuevo va **antes** que la caja con la migración 47. Con el núcleo viejo, las entregas con `payments` y los reclamos con `warrantyOf` se quedan en la cola de la caja y suben solos después. V41 dispara el *workflow* Deploy, que el dueño aprueba.
- **Cuadrar los vouchers**: el folio local de una reparación pagada con tarjeta es del mismo contador que las ventas, así que la lista de vouchers del día no tiene huecos ni repetidos.
- **El reclamo de garantía no devuelve dinero**: si el cliente quiere su dinero de vuelta, eso es otra decisión del dueño fuera de este flujo.
- **Pendiente:** facturar el cobro de una reparación (hoy no se factura, ni en efectivo ni con tarjeta).

## Alternativas descartadas
- **Guardar los últimos 4 dígitos de la tarjeta** para identificar el pago: es un dato de la tarjeta y nunca entra al sistema.
- **Que el núcleo rechace un reclamo vencido** con su propio reloj: una caja que sube días después con la garantía vigente ese día quedaría en cuarentena.
