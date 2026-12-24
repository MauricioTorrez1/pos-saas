# ADR 0135: Refacciones, entrega, cobro y garantía de las reparaciones

Estado: Aceptada · Fecha: 2026-12-24 · Concreta F2-22 y F2-23. Amplía el ADR 0132 (órdenes de reparación), el ADR 0003 (inventario como libro de movimientos) y el ADR 0040 (cola de sincronización).

## Contexto
Con F2-17 y F2-19 el taller ya recibe equipos con folio y los mueve por estados, pero:

- **F2-22**: las refacciones que se le ponen a un taladro (carbones, un switch, un metro de cable) salen del anaquel sin que el inventario se entere.
- **F2-23**: al entregar, la cajera cobra «lo que falta» en una venta suelta y nadie anota la garantía; si el cliente regresa a los 20 días, no hay cómo saber si todavía le toca.

Las reglas que no se rompen: el inventario es un libro inmutable de movimientos, el dinero va en centavos enteros, cada operación de red lleva UUIDv7 y llave de idempotencia, y la caja vende en efectivo sin internet.

## Opciones
**Cómo salen las refacciones del inventario**
1. **Un ajuste de inventario (`adjustment`) con el motivo «Reparación TLAP-RC1-00001».** No hay código nuevo, pero la refacción se confunde con un faltante del conteo y el ajuste pide el PIN del dueño.
2. **Un movimiento nuevo del libro, `repair_part`, ligado a una fila de solo agregar `repair_part` de la orden.** El kárdex dice «Refacción de reparación», la orden lista lo que lleva y el núcleo lo valúa como cualquier salida.

**Cómo se cobra el saldo al entregar**
1. **Convertir la orden en una venta del mostrador** (como una cotización, F2-07) con una línea «Reparación» por el saldo. Daría tarjeta y transferencia, pero son dos pasos que no comparten transacción: la venta se cobra en la pantalla de venta y la orden se marcaría entregada después, y si la caja se apaga en medio queda una orden «Lista» ya cobrada. Además, la venta llevaría solo el saldo y el anticipo seguiría fuera de ella.
2. **Una entrada de efectivo de la caja**, como el anticipo (ADR 0132): «Cobro de reparación TLAP-RC1-00001», escrita en la misma transacción que la entrega. Cuenta en el corte y viaja al núcleo con lo que ya existe.

**Dónde vive la garantía**
1. **Un texto en la nota de la entrega.** No se puede preguntar «¿sigue vigente?».
2. **Días de garantía y su último día (`warrantyUntil`) en una fila de solo agregar `repair_delivery`.**

## Decisión
**Opción 2, opción 2 y opción 2.**

### Refacciones (F2-22)
- Se agregan **solo mientras la orden está «En reparación» o «Esperando refacción»**, por código de barras o por nombre, con la cantidad en la unidad del producto (piezas completas; metros, kilos o litros con 3 decimales).
- Cada refacción es una fila de **`repair_part`** (migración local **46**, núcleo **V38**) con el producto, su nombre y su precio de venta de ese momento, y escribe en la misma transacción un movimiento **`repair_part`** del libro con la cantidad negativa (`source = 'repair_part'`, `source_id` = id de la refacción). La existencia se sigue calculando sumando el libro.
- **Regresar al anaquel** es otra fila con cantidad negativa y su movimiento positivo; nunca se borra ni se edita. No se puede regresar más de lo que se usó en esa orden (la caja lo revisa y el núcleo también).
- No pide el PIN del dueño: lo hace quien repara, queda en la bitácora (`repair.part_used`, `repair.part_returned`) y no cambia dinero.
- Viaja como una operación nueva, **`repair_order.part_used`**, con su llave de idempotencia (`opId`) y su `partId`. En el núcleo, la misma operación escribe `repair_part` y una fila de `stock_movement` de tipo `repair_part` con el mismo id; la valuación del inventario la lee como cualquier salida, sin cambios.
- El precio de la refacción es **solo una referencia**: el cobro es el total de la reparación (abajo), que ya incluye las refacciones del presupuesto.

### Entrega, cobro y garantía (F2-23)
- Solo se entrega una orden **«Lista»**, y solo con el botón **«Entregar al cliente»**: el cambio de estado normal ya no acepta `delivered`.
- La pantalla propone el **total**: el presupuesto si lo hay; si no, las refacciones a su precio de venta. Quien entrega lo puede cambiar.
- **Saldo = total − anticipo**, en centavos. El total no puede ser menor que el anticipo. Con saldo, la caja debe estar abierta («Abre la caja para cobrar la reparación»); el saldo entra como **entrada de efectivo** con el motivo «Cobro de reparación TLAP-RC1-00001». Sin saldo (el anticipo lo cubrió) no se toca la caja.
- «Paga con» es opcional y solo calcula el cambio en pantalla, como en el cobro de una venta.
- **Garantía**: 30 días por omisión, de 0 a 365. El último día es el día local de la entrega más esos días (`2026-12-24` + 30 = `2027-01-23`) y cubre ese día completo. Con 0 días no hay garantía.
- Todo va en **una transacción**: el cambio a `delivered`, la fila de `repair_delivery` y la entrada de efectivo. Al núcleo viaja como el mismo `repair_order.status_changed` de siempre con un objeto **`delivery`** (`deliveryId`, total, anticipo, saldo, `cashMovementId`, días y último día). El núcleo revisa que el anticipo sea el de la orden y que el saldo sea total − anticipo; si no, la operación va a cuarentena.
- Una caja anterior (0.2.40) que entregue sin `delivery` sigue aceptada: el cambio se guarda y la entrega queda sin cobro registrado.
- **Comprobante de entrega**: al entregar se imprime «ENTREGA DE REPARACIÓN» con el folio, el equipo, las refacciones, el total, el anticipo, lo cobrado, la garantía «30 días, hasta 23 ene 2027» y al pie «Presente este comprobante para hacer válida la garantía». Cada copia anota qué comprobante fue (`repair_print.receipt`), así la primera copia de la entrega no sale como reimpresión.
- En la orden se ve el total, lo cobrado y la garantía con **«Vigente»** o **«Vencida»**.

## Consecuencias
- El inventario baja al poner la refacción, no al entregar: si el cliente no aprueba, la refacción se regresa y el libro lo muestra.
- **Orden de despliegue:** el núcleo con V38 y el contrato nuevo va **antes** que la caja que manda `repair_order.part_used` y `delivery`; con el núcleo viejo se quedan en la cola de la caja y suben solos después. V38 dispara el *workflow* Deploy, que el dueño aprueba.
- **El cobro de la reparación no es una venta:** no lleva IVA desglosado, no se factura desde la caja y el estado de resultados (E1-56) no lo cuenta como venta; el corte sí lo cuenta como entrada de efectivo. Es igual que el anticipo del ADR 0132.
- **Pendientes:**
  - **F2-23b**: cobrar el saldo con tarjeta o transferencia (teclas T y S, folio de tarjeta del ADR 0126) y facturarlo, convirtiendo la entrega en una venta con su línea de servicio en una sola transacción.
  - **F2-25**: reclamo de garantía (reabrir una orden entregada mientras la garantía está vigente).

## Alternativas descartadas
- **Descontar las refacciones al entregar:** el anaquel ya no las tiene desde que se pusieron; el inventario mentiría durante días.
- **Guardar la existencia de la refacción como columna:** rompe el libro inmutable del ADR 0003.
