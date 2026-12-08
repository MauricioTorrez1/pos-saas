# ADR 0095: Apartados, crédito con límite y abonos con antigüedad de saldos

Estado: Aceptada · Fecha: 2026-12-07 · Concreta F2-08, F2-09 y F2-10 (RF-047, RF-048). Se apoya en los ADR 0011 (dinero en enteros), 0023 (IVA por línea), 0026 (formas de pago en un disparador), 0032 (libro de inventario), 0077 (cotizaciones en la caja) y 0092 (clientes).

## Contexto
La tlapalería fía a clientes de confianza (maestros, vecinos) y aparta mercancía con un anticipo. Hoy lo lleva en una libreta. El núcleo aún no está en producción, así que la caja tiene que poder hacerlo todo sola; cuando el núcleo esté, debe sumar lo de varias cajas sin perder nada.

## Decisiones

### Cuentas de clientes: un libro de movimientos de solo agregar
- Cada cliente tiene un **límite de crédito** en centavos (`creditLimitCents`, 0 = sin crédito). Solo el dueño lo pone: en la caja con su PIN, en el panel con el permiso `customer.credit` (solo dueño). Viaja con el cliente (`customer.upserted`, ADR 0092; una caja anterior a 0.2.23 lo manda sin límite y el núcleo conserva el que tenía).
- El saldo **no se guarda**: se calcula del libro `account_entry` (en la caja y en el núcleo), que nunca se cambia ni se borra. Movimientos: `charge` (venta a crédito), `payment` (abono) y `refund` (devolución de una venta a crédito, que baja el saldo). Cada uno con UUIDv7.
- **Venta a crédito**: es una venta normal con una parte de pago `account` («A crédito»). Un disparador de la caja escribe el cargo en el libro en la misma transacción que el pago, así no puede existir uno sin el otro. La venta necesita cliente: lo exige otro disparador en la caja, y el núcleo pone en cuarentena una venta a crédito sin cliente. `account` no cuenta en el corte: no entró dinero.
- **Abono**: `account_payment.recorded` con forma de pago (efectivo, transferencia o tarjeta tecleada con folio), sesión de caja y quién lo cobró. Cuenta en el corte por forma de pago, como una venta. Un abono **no puede pasar el saldo**: la caja ofrece cobrar solo el saldo (no hay «saldo a favor», que sería un pasivo nuevo sin pedirlo).
- **Devolución** de una venta a crédito: la parte `account` se devuelve a la cuenta (`refund` en el libro), no en efectivo.
- **Antigüedad de saldos**: los abonos se aplican a los cargos más viejos primero (FIFO, sin guardarlo: se calcula). Lo pendiente de cada cargo cae en 0–30, 31–60, 61–90 o más de 90 días desde su fecha. En el núcleo es una consulta SQL con sumas acumuladas; en la caja, la misma regla en TypeScript con las mismas pruebas.
- **Estado de cuenta**: movimientos con saldo corrido. En la caja se imprime en la impresora de tickets; en el panel es una página para imprimir o guardar como PDF.

### El límite sin internet (RF-048)
RF-048 dice «sin internet, no se ofrece crédito». La regla de la caja:
1. **Caja sola, sin núcleo configurado** (la tienda hoy): el libro local es completo; el límite se revisa contra él. Es exacto.
2. **Con núcleo y la última sincronización hace menos de 5 minutos**: se revisa contra el libro local, que ya trae los movimientos de las otras cajas.
3. **Con núcleo y sin sincronizar hace más de 5 minutos**: la caja dice «Sin conexión: el saldo puede no incluir otras cajas» y el crédito solo sale con el **PIN del dueño**.
- Pasar el límite también pide el PIN del dueño (y la bitácora lo anota con el monto, `credit.over_limit` o `credit.stale_balance`). Si el dueño es quien cobra, su sesión cuenta como autorización, igual que en el resto de la caja, y la bitácora lo anota igual.
- La revisión corre en el proceso principal justo antes de la transacción que escribe el pago y el cargo, **sin ceder el turno** (no hay `await` ni otra tarea entre las dos). Node atiende una petición a la vez, así que dos ventas a crédito de la misma caja no pueden pasar el límite juntas.
- **Riesgo aceptado**: con dos cajas sin internet, cada una puede fiar hasta el límite sin ver la otra. Con una sola caja no pasa. El núcleo nunca rechaza una venta ya cobrada (el libro es inmutable): la registra, y si el saldo pasa el límite anota `credit.over_limit` y el reporte de antigüedad marca la cuenta. Antes de vender en varias sucursales (Fase 4) se puede agregar una autorización en línea.

### Apartados: documentos de la caja con reserva aparte del libro de inventario
- Un apartado copia productos, cantidades y precios con IVA (como una cotización, ADR 0077), necesita cliente y un anticipo mínimo del 10 % (configurable más adelante), y vence a los 30 días.
- **La reserva no es un movimiento de inventario.** La mercancía no sale de la tienda hasta que se entrega; el libro de inventario solo registra lo que se mueve. Las líneas de un apartado abierto y no vencido son la reserva: «disponible = existencia − apartado». El kardex del producto muestra «Apartado» y «Disponible»; la caja no bloquea la venta de lo apartado (el dueño decide en el mostrador). Al entregar, la venta normal saca la mercancía del libro.
- **Anticipo y abonos** son dinero de la sesión de caja (`layaway_payment`) y cuentan en el corte por forma de pago.
- **Entregar** exige el saldo en cero (el último abono se cobra en el mismo diálogo) y registra una venta con la parte de pago `layaway` por el total: los ingresos se reconocen al entregar, y `layaway` no cuenta en el corte porque ese dinero ya se contó al recibirlo. La venta usa el id del apartado como llave de idempotencia: si se corta la luz a la mitad, entregar otra vez completa la misma venta. Si después se devuelve algo de esa venta, se regresa en efectivo, porque el dinero ya está en el cajón.
- **Vencer**: un apartado vencido deja de reservar (estado calculado, como la cotización vencida); el dinero sigue ahí hasta que se cancele o se extienda la fecha (dueño).
- **Cancelar**: con motivo; la cajera necesita el PIN del dueño. Se devuelve lo pagado en efectivo, menos lo que el dueño decida retener (0 por omisión, nunca más de lo pagado). La devolución sale de la sesión de caja y cuenta en el corte.
- Los apartados viven en la caja, como las cotizaciones; el núcleo ve la venta de la entrega y los cortes.

## Consecuencias
- Contrato: nueva operación `account_payment.recorded`, formas de pago `account` y `layaway` en `sale.completed`, `account` en `return.registered`, y la entidad `account_entry` en la descarga, para que cada caja vea los cargos y abonos de las otras.
- Núcleo: Flyway V26 (`account_entry` con RLS y sin UPDATE/DELETE para `pos_app`), módulo `receivables`, permisos `customer.credit` (dueño) y `receivables.read` (dueño y gerente), `PUT /customers/{id}/credit-limit`, `GET /customers/{id}/statement` y `GET /receivables/aging`.
- Caja: migración local 34, versión 0.2.23. Campo «A crédito» (F8) en el cobro cuando la venta tiene cliente; cuenta del cliente con abonos, límite e impresión del estado de cuenta; «Apartar» en la venta; diálogos «Apartados» y «Por cobrar».
- Panel: «Por cobrar», estado de cuenta imprimible por periodo y el límite en la ficha del cliente (solo dueño).

## Alternativas descartadas
- **Saldo guardado en la fila del cliente**: dos cajas lo pisarían; un libro de solo agregar se une sin conflictos.
- **Reservar con un movimiento de salida del inventario**: la mercancía seguiría en la tienda y el libro diría que salió; cancelar obligaría a un movimiento de regreso.
- **Reconocer la venta al apartar**: el cliente puede no recogerla; se reconoce al entregar.
- **Crédito solo con internet**: la tienda no tiene núcleo aún y fía todos los días.
