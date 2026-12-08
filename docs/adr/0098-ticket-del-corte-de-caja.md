# ADR 0098: Ticket del corte de caja con todos sus datos

Estado: Aceptada · Fecha: 2026-12-08 · Concreta E1-69. Se apoya en los ADR 0011 (dinero en enteros), 0060 (resumen F11 de solo lectura), 0061 (diseño del ticket), 0072 (estado de resultados), 0075 (preguntar si imprimir), 0078 (corte suplementario), 0094 (pagos a proveedores desde la caja) y 0097 (apartados, crédito y abonos).

## Contexto
El dueño pidió: «Al momento del corte que imprima un ticket con todos los datos del corte: número de monedas y billetes, ventas totales (con y sin IVA, brutas y netas), costo de lo vendido, utilidad del día y otros indicadores importantes». Hasta hoy el corte solo se veía en la pantalla y se guardaba en la base; no quedaba papel para firmar ni para guardar con el efectivo. La pantalla de conteo ya pedía billete por billete y el corte ya guardaba el desglose (`cash_cut.denominations`), así que no hace falta capturar nada nuevo.

## Decisiones

### Las cifras salen de las mismas lecturas que el corte y el F11
- **Efectivo**: las mismas tablas que suma el corte (`payment`, `account_entry`, `layaway_payment`, `cash_movement`, `refund_payment`), separadas por origen. Las salidas se clasifican por su liga: un movimiento con `supplier_payment` es pago a proveedor, con `expense` es gasto, y el resto es retiro parcial. La suma de las líneas da exactamente el efectivo esperado que guardó el corte; una prueba lo verifica.
- **Ventas, devoluciones, costo, utilidad, margen y más vendidos**: `DashboardService.sessionFigures`, que reusa las consultas privadas del F11 (`#totals`, `#cancellations` y `topSellers`) con el alcance de la sesión (`s.cash_session_id = ?`, `r.cash_session_id = ?`) y el costo de la vista del dueño (costo tecleado o promedio ponderado). Si el F11 cambia su regla de ventas netas, el ticket la hereda sin tocarlo. Las ventas canceladas antes de cobrarse (`status = 'cancelled'`) nunca cuentan como venta.
- Todo es entero: centavos, milésimas y puntos base; el margen se imprime desde puntos base sin pasar por flotantes.

### Qué imprime
- **Encabezado**: nombre y encabezado del diseño del ticket, «CORTE DE CAJA» o «CORTE SUPLEMENTARIO», caja (`T1`) y folio del corte (`C-000042`, su lugar entre los cortes de la caja), día de la sesión, quién abrió y cuándo, quién hizo el corte y cuándo, los primeros 8 caracteres del id de la sesión, y «REIMPRESIÓN» desde la segunda impresión.
- **Conteo**: cada billete y moneda con cantidad × valor = importe, y el total contado. Un corte viejo sin desglose dice «Sin desglose de billetes».
- **Efectivo en caja**: fondo, ventas en efectivo, abonos a cuentas, abonos a apartados, entradas, retiros, pagos a proveedores, gastos, devoluciones, devoluciones de apartados, esperado, contado y SOBRANTE / FALTANTE / CUADRA.
- **Tarjeta y transferencia**: esperado, contado y diferencia; el motivo de la diferencia.
- **Día completo** (corte suplementario, ADR 0078): el corte original no cambia; se imprime el día sumado.
- **Ventas por forma de pago**: efectivo, tarjeta (también la tecleada), transferencia, crédito y apartados entregados.
- **Ventas**: tickets, brutas con y sin IVA, IVA bruto, devoluciones, netas con y sin IVA, IVA neto.
- **Cancelaciones y cambios**: ventas canceladas completas (devueltas en esta sesión hasta su total), ventas sin cobrar, ventas abandonadas antes de cobrar (de la bitácora), cambios de precio con la rebaja neta (de `sale.price_override` en la bitácora, cantidad × diferencia de precio, redondeo a la mitad hacia arriba) y líneas de «Varios».
- **Solo en el ticket completo — indicadores agregados**: ticket promedio, venta mayor, partidas, piezas netas, primer y último folio, vendido a crédito y cobrado en cuentas, abonos y devoluciones de apartados. Se agregaron porque son los que el dueño revisa para detectar errores o fugas: una venta mayor rara, un hueco de folios, mucho «Varios» o muchos cambios de precio.
- **Solo en el ticket completo y para quien puede verlo — utilidad**: costo de lo vendido, utilidad bruta, margen y cuántos productos sin costo quedaron fuera.
- **Más vendidos**: los 5 de mayor importe, con su cantidad.
- **Firmas**: renglón para la cajera (con su nombre) y para el dueño o encargado, y la hora de impresión.

### Cuándo y cuál
- Ajuste nuevo «Ticket del corte» en Ajustes (solo el dueño), guardado en `register_setting` (`cut_ticket`), sin migración: **al hacer el corte** preguntar (de fábrica), imprimir siempre o no imprimir; **versión** corta o completa (de fábrica, completa); y **mostrar costo y utilidad cuando el corte lo hace una cajera** (de fábrica, apagado).
- **Recomendación documentada**: dejar apagado el costo y la utilidad para la cajera. Son números del dueño (como en el F11, ADR 0060); el dueño los ve siempre en el ticket completo. La regla se decide en el proceso principal con el rol de quien imprime, no en la pantalla.
- Después del corte la caja sigue la elección; desde «Cortes anteriores» (F9 en la caja) solo ofrece: nunca imprime sola. F2 imprime, F4 muestra el ticket tal como sale y F8 lo guarda en PDF.
- Una sola copia aunque el diseño pida más: las copias son para el ticket del cliente.

### Sin impresora
- La vista previa usa las mismas líneas que la impresora, al ancho del papel. «Guardar PDF» pinta esas líneas en una tira del ancho del papel con el PDF de Chromium que ya usa la caja. Sin impresora configurada, «Imprimir» lo dice y ofrece la vista previa o el PDF.

### Reimpresión y bitácora
- Cada impresión escribe `cash_cut.ticket_printed` en la bitácora con quién la hizo. Si ya hay una, el ticket dice «REIMPRESIÓN». No se agrega tabla.

## Consecuencias
- Caja: versión de parche nueva, sin migración. Canales `cut-ticket:*` con su puente `window.cutTicket`; `CutReportReader`, `composeCutTicket` y `DashboardService.sessionFigures`; vista «Cortes anteriores» y acciones del ticket en el diálogo de caja; pestaña «Ticket del corte» en Ajustes.
- El ticket cabe en papel de 58, 72 y 80 mm con cualquier fuente y tamaño: cada renglón se recorta al ancho (pruebas a 32, 42 y 48 columnas, fuentes A y B y los tres tamaños).
- Núcleo y contrato sin cambios: el corte ya viaja en `cash_session.closed`.

## Alternativas descartadas
- **Calcular las ventas del ticket con consultas propias**: dos reglas de ventas netas tarde o temprano no cuadran con el F11.
- **Guardar las cifras del ticket al hacer el corte**: congelaría también errores; el corte guarda lo esencial (esperado, contado, desglose) y lo demás se recalcula de libros inmutables, así que la reimpresión sale igual.
- **Ocultar el costo en la pantalla y no en el proceso principal**: una cajera podría pedirlo por el puente.
- **Imprimir también al reimprimir desde la lista según el ajuste**: abrir la lista no debe sacar papel.
