# ADR 0095: Complementos de pago: un pago por complemento, el id del pago como llave de idempotencia y el saldo siempre calculado

Estado: Aceptada · Fecha: 2026-12-07 · Concreta F2-03 (RF-058). Usa los ADR 0050, 0080 y 0082.

## Contexto
Una factura a crédito se emite con método de pago PPD («pago en parcialidades o diferido») y forma de pago 99 («por definir»). Cada vez que el cliente paga, el SAT pide un CFDI de tipo P, el complemento de pago («Pagos 2.0»). Ese complemento dice qué factura paga (su UUID), qué parcialidad es (`NumParcialidad`), cuánto se debía antes (`ImpSaldoAnt`), cuánto se paga (`ImpPagado`) y el IVA que va dentro del pago.

Las cuentas por cobrar (F2-09) y los abonos (F2-10) todavía no existen, así que nadie registra hoy un pago a crédito en el sistema. Hace falta una forma de registrar el pago contra la factura y timbrar su complemento.

## Opciones
1. **Esperar a F2-09/F2-10** y emitir el complemento cuando llegue un abono. No desbloquea nada ahora.
2. **Un servicio del núcleo que registra el pago contra una factura PPD y timbra su complemento, más una acción en el panel.** Después, F2-10 llama al mismo servicio.
3. **Emitir el complemento en Facturapi a mano.** No deja rastro en el sistema ni saldo calculado.

## Decisión
Opción 2.

- **Factura PPD:** `POST /invoices` acepta `paymentMethod` (`PUE` por omisión, o `PPD`). Con PPD la forma de pago es 99, que el núcleo pone si no viene. Cualquier otra forma se rechaza con `must_be_99_for_ppd`. La columna `invoice.payment_method` (V26) lo guarda.
- **Tabla `invoice_payment`** (V26, con RLS):
  - Una fila por pago recibido y su complemento.
  - El `id` es el UUIDv7 que manda el cliente y es la llave de idempotencia. Mandar el mismo pago otra vez devuelve el mismo complemento.
  - Usa la misma máquina de intentos que `invoice` (`pending` → `stamped` | `failed`) y las mismas columnas de cancelación.
- **Saldo nunca guardado:** el saldo es el total de la factura menos los pagos vivos (pendientes o timbrados, y no cancelados). El núcleo lo calcula dentro del candado de facturación, así que dos pagos simultáneos no pasan del total.
  - Un pago mayor que el saldo se rechaza con `exceeds_balance`.
  - Si ya no se debe nada, el rechazo es `already_paid`.
  - La parcialidad es el número de pagos vivos más uno. Un índice único sobre las parcialidades vivas evita que dos pagos compartan número.
- **IVA del pago:** por cada tasa de la venta, la base pagada es `base × pago / total` con redondeo a la mitad hacia arriba, en enteros. Con una sola tasa, las bases de los abonos suman la base completa (4,310 + 5,690 = 10,000 en la prueba).
- **Respuesta perdida:** si Facturapi no responde (503 `outcome_unknown`), el siguiente intento busca primero el complemento por `external_id` antes de timbrar otro, como en el ADR 0050.
  - Un pago rechazado queda `failed`, no cuenta en el saldo y se puede reenviar con el mismo id.
  - El mismo id con otro importe o en otra factura se rechaza con 409 `payment_id_reused`.
- **Cancelación:** un complemento se cancela con motivo 02 o 03 por `POST /invoices/payments/{id}/cancel`, solo el dueño, con el flujo del ADR 0082.
  - Al aceptarse la cancelación, su importe vuelve a deberse y el pago que lo sustituye toma su número de parcialidad.
  - Una factura con pagos vivos no se cancela (409 `has_payments`): primero se cancelan sus complementos.
- **Permisos:** `GET /invoices/payments` y `POST /invoices/{id}/payments` con `invoice.issue` (dueño y encargado). Cancelar y consultar la cancelación con `invoice.cancel` (solo el dueño).
- **Bitácora:** cada complemento deja `invoice.payment.stamped` o `invoice.payment.failed`.
- **Panel:**
  - En «Facturas», una factura PPD muestra «A crédito: se deben $X» y el formulario «Registrar pago» (importe, forma de pago, fecha).
  - El navegador genera el UUIDv7 del pago y lo conserva solo mientras el resultado es desconocido.
  - La sección «Pagos de facturas a crédito» lista los pagos y deja al dueño cancelarlos.

## Consecuencias
- F2-10 (abonos) solo tiene que llamar a `PaymentComplementService.register` con el id del abono.
- Un pago cubre una sola factura. Un pago que liquida varias facturas en un complemento queda para F2-10, si el contador lo pide.
- El panel todavía no tiene formulario para emitir la primera factura individual. Una factura PPD se emite por la API (`POST /invoices` con `paymentMethod: "PPD"`) hasta que exista ese formulario.
- Sin tipo de cambio: todo en pesos (MXN).

## Por confirmar con el contador
- Qué ventas se facturan a crédito (PPD) y cuál es el plazo para emitir el complemento (el SAT pide el día 5 del mes siguiente al pago).
- Que el cálculo del IVA por tasa coincida con lo que espera, probado con la llave de prueba de Facturapi.
- Si quiere complementos que paguen varias facturas a la vez.
