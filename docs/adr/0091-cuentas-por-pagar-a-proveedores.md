# ADR 0091: Cada recepción abre una cuenta por pagar con IVA, que vence según el crédito del proveedor, y se paga en efectivo de la caja o por transferencia

Estado: Aceptada · Fecha: 2026-12-07 · Concreta F2-14. Se apoya en los ADR 0001 (monolito modular), 0011 (dinero en enteros), 0040 (outbox), 0089 (proveedores con días de crédito) y 0090 (recepción de mercancía).

## Contexto
Desde F2-13 lo que llega del proveedor entra al inventario con su costo real, pero lo que se le debe solo existía en la cabeza del dueño o en las facturas en papel. RF-051 pide registrar saldos y pagos a proveedores, ver qué tan vencido está cada saldo y el estado de cuenta de cada proveedor. Los pagos en efectivo salen del cajón y deben cuadrar en el corte; una transferencia no toca el cajón.

## Decisiones

**Una cuenta por pagar por recepción, congelada al recibir.** La migración local 32 crea `supplier_payable`: la recepción, el proveedor, el importe con IVA, el día local en que llegó y el día en que vence (el día que llegó más los días de crédito que el proveedor tenía en ese momento). Se escribe en la misma transacción que la recepción, después de ella en el outbox, para que el núcleo la reciba en orden. El IVA se calcula por renglón sobre su importe antes de IVA a la tasa de su producto, redondeando a la mitad hacia arriba, con enteros. Si después cambian los días de crédito o la tasa, lo ya recibido no cambia. La migración rellena las recepciones que ya existían.

**Un pago va contra una recepción y nunca pasa de su saldo.** `supplier_payment` guarda importe, forma (`cash` o `transfer`), referencia opcional, quién pagó y quién autorizó. El saldo es la cuenta menos sus pagos; se calcula, nunca se guarda. Un disparador rechaza un pago mayor que el saldo, y las dos tablas no se editan ni se borran. Un pago equivocado no se edita: el saldo se ajusta con el siguiente pago o con una nota del proveedor (fuera de esta tarea).

**El efectivo sale de la caja; la transferencia no.** Un pago en efectivo necesita la caja del día abierta y escribe, en la misma transacción, una salida de efectivo «Pago a proveedor: REC-0001 de …» con `CashSessionStore.writeMovement`, así que el corte lo cuenta como cualquier retiro y viaja como `cash_movement.recorded`. El pago guarda el id de ese movimiento; una restricción exige que un pago en efectivo tenga su movimiento y una transferencia no.

**Antigüedad y estado de cuenta se calculan en la caja.** «Por pagar» (**F5** en «Pedido al proveedor») muestra lo que se debe a cada proveedor en cinco columnas: por vencer, 1 a 30, 31 a 60, 61 a 90 y más de 90 días vencido, con totales. Al elegir un proveedor se ve su estado de cuenta: cargos por recepción y abonos por pago con saldo acumulado, y las recepciones con saldo, cada una con «Pagar». El importe empieza con el saldo; **F2** guarda. Solo el dueño, o un cajero con el PIN de un dueño. Funciona sin internet.

**El núcleo lo guarda en `purchasing`.** Los tipos nuevos `supplier_payable.opened` y `supplier_payment.recorded` llegan a `PayablesRecorder`. Una cuenta pide que su recepción exista y sea del mismo proveedor; un pago pide que su cuenta exista, sea del mismo proveedor y no pase del saldo; si no, va a cuarentena. Flyway V22 crea `supplier_payable` y `supplier_payment` con RLS forzada y solo agregar. El id del movimiento de efectivo se guarda sin llave foránea porque la tabla es del módulo `cash` (ADR 0001).

## Alternativas descartadas
- **Calcular la cuenta al vuelo desde las recepciones.** No guardaría los días de crédito ni la tasa del momento; un cambio posterior movería saldos viejos.
- **Pagos que se reparten solos entre varias recepciones.** Es más cómodo con muchas facturas, pero oculta qué factura se pagó; se puede agregar después sobre esta base.
- **Pagar sin caja abierta y anotar el efectivo aparte.** El corte no cuadraría.
- **Guardar el saldo en una columna.** Rompe el libro de solo agregar y se desincroniza.

## Consecuencias
- El corte del día incluye los pagos en efectivo a proveedores como salidas.
- Las notas de crédito y devoluciones a proveedores, y los pagos que se reparten solos, quedan para después.
- La antigüedad usa el día local de la caja; en el núcleo se puede recalcular con las mismas columnas.
