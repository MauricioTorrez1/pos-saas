# ADR 0100: Las ventas canceladas no cuentan en «Resumen» y «Ventas del día» lista cada ticket

Estado: Aceptada · Fecha: 2026-12-08 · Concreta E1-68. Se apoya en los ADR 0011 (dinero en enteros), 0025 (devoluciones), 0047 (PIN del dueño), 0060 (tablero), 0061 (cancelar ventas sin perder rastro), 0072 (estado de resultados), 0073 (reporte ilustrado) y 0076 a 0078 (día atrasado).

## Contexto
El dueño cancela una venta cobrada desde «Ventas» (Mayús F4). Desde el ADR 0061 eso se guarda como **una devolución de todas las líneas**: la venta sigue `completed` (nunca se borra) y el dinero y la mercancía regresan por `sale_return`. Así el corte de caja y la venta neta de «Resumen» (F11) salen bien, pero todo lo que suma «las ventas completadas» seguía contando la venta cancelada: «Ventas totales», tickets, venta promedio, más vendidos, formas de pago, ventas por cajero, por hora y la tendencia, el estado de resultados (ventas brutas y devoluciones infladas por igual) y sus exportaciones a Excel, PDF y el reporte ilustrado. El dueño lo vio en la tienda: «cuando se cancela una venta también se reste el monto del resumen».

También pidió ver en F11 **todas las ventas del día con su ticket** para llevar el control del día y del corte.

Revisión del corte de caja (`CashSessionStore.totals`): suma los pagos de las ventas de la sesión y resta los reembolsos de las devoluciones de la sesión, por forma de pago. Una cancelación en la misma sesión se compensa sola, así que **el corte ya estaba bien** y no se cambia.

## Decisiones

### Una sola regla para una venta cancelada, en SQL compartido
- **Venta cancelada de un periodo** = venta cobrada que cae en el periodo y cuyas devoluciones hechas **antes del final del periodo** suman todo su total. No importa si se canceló desde «Ventas» o se devolvió todo desde «Devolución» (F4): económicamente es lo mismo.
- Esa venta **no cuenta en ningún lado**: ni como venta (tickets, totales, IVA, formas de pago, cajeros, horas, más vendidos, costo y margen) ni como devolución. Se cuenta aparte en `cancelledSales` («Ventas canceladas»).
- La regla vive en `cancelled-sale-sql.ts` y la usan `DashboardService` (resumen, turno de la cajera, estado de resultados y por eso el reporte ilustrado y las exportaciones), `ReportService` (reporte diario) y `DaySalesService`. Así todos los consumidores coinciden.
- **Cancelada en otro periodo**: si la venta se cobró el lunes y se canceló el martes, el lunes la conserva tal como cerró (su corte la contó) y el martes muestra el reembolso como devolución, igual que cualquier devolución. Una semana que incluye los dos días no cuenta ninguna de las dos.
- **Devoluciones parciales**: sin cambios. Cuentan en el periodo en que se hacen y se restan en la venta neta; la venta sigue contando.
- **Cobros no terminados** (`status = 'cancelled'`, ventas que se abandonaron antes de cobrarse): siguen contándose aparte como antes; en pantalla se llaman ahora «Cobros no terminados» para no confundirlos con las ventas canceladas.
- La venta cancelada **sigue visible** en «Ventas», en la búsqueda de F11 y en «Ventas del día», marcada como cancelada. Nada se borra.

### El ticket del corte (E1-69) sigue la misma regla
- Sus ventas brutas y netas, devoluciones, más vendidos, ventas por forma de pago y vendido a crédito se leen **al momento del corte** con la misma regla: una venta de la sesión devuelta completa antes del corte no cuenta ni como venta ni como devolución. Una reimpresión dice lo mismo aunque después se cancele una venta de esa sesión.
- El efectivo por origen no cambia: el cobro de la venta cancelada entró y su reembolso salió del cajón, así que el esperado sigue cuadrando con lo contado.

### «Ventas del día» en F11
- Pestaña nueva de «Resumen». Por omisión, **hoy**; el dueño elige otro día o «Caja abierta» (la sesión abierta, lo mismo que mide el corte).
- Cada venta cobrada con folio, hora, cajero, cliente, formas de pago, número de artículos, total y estado: **Completada**, **Cancelada**, **Con devolución**, más las marcas **A crédito** y **Día atrasado**. El estado usa todas las devoluciones hasta hoy; si se canceló después del día, la fila dice «Cancelada» pero sigue contando en el total de ese día (regla de arriba).
- Acciones por fila: **Ver** (productos, pagos, devuelto), **Reimprimir** y **Cancelar** / **Devolver**, que cierran F11 y abren «Ventas» o «Devolución» con el folio ya escrito: los permisos (PIN del dueño, caja abierta) siguen siendo los de esos diálogos.
- Filtros en pantalla (estado, cajero, forma de pago y texto por folio, cliente o producto) y la búsqueda de F11 de siempre en la pestaña «Resumen».
- **Totales por forma de pago**: ventas que cuentan, reembolsos de las devoluciones que cuentan (también de ventas de días anteriores) y neto. La venta neta es la misma de «Resumen» para el mismo día, y el neto de Efectivo, Tarjeta y Transferencia de la «Caja abierta» es lo que el corte espera de las ventas (el corte además suma fondo, entradas y salidas, y abonos de clientes y apartados). Hay prueba que lo compara con `expectedCut`.
- F3 y F4 en la pestaña guardan la lista en Excel o PDF con los mismos escritores del tablero.
- **Permisos**: el dueño ve todo. La cajera ve solo lo que cobró en la caja abierta, como «Mi turno», salvo que escriba el PIN del dueño; un PIN equivocado se anota (`report.day_sales_denied`).

## Consecuencias
- Sin migración local ni cambios de contrato: la regla se calcula al leer. `DashboardSummary` gana `cancelledSales`.
- Cada consulta de ventas lleva una subconsulta por venta contra `sale_return` (índice `sale_return_by_sale`); la prueba de un año de ventas sigue por debajo de 300 ms.
- Caja 0.2.25 (o la siguiente libre al fusionar).

## Alternativas descartadas
- **Marcar la venta como `cancelled` después de cobrada**: rompe la máquina de estados (ADR 0025), el folio y la inmutabilidad; el núcleo ya recibió `sale.completed`.
- **Reconocer la cancelación por el texto «Cancelación de venta:» del motivo**: frágil, y una devolución total desde F4 quedaría distinta de una cancelación siendo lo mismo.
- **Quitar la venta de su día aunque se cancele días después**: cambiaría un día ya cortado y su resumen dejaría de cuadrar con el corte.
- **Restar las cancelaciones solo en la venta neta (como antes)**: es lo que el dueño reportó como error; tickets, promedio, más vendidos y formas de pago seguían inflados.
