# ADR 0105: Mover una venta a otro día y devoluciones de una captura atrasada en su día

Estado: Aceptada · Fecha: 2026-12-11 · Concreta E1-74. Se apoya en los ADR 0047 (PIN del dueño), 0076 (captura atrasada), 0078 (sesiones por día), 0100 (ventas canceladas fuera del resumen) y 0103 (costos con IVA).

## Contexto
El dueño pidió: «En el menú de Ventas agregar un botón con la opción de mover venta a otro día». Caso real: mientras capturaba las ventas del día anterior (E1-60), un cajero cobró ahí una venta de hoy. La canceló dentro de esa captura y la volvió a cobrar hoy. En «Resumen» (F11) de hoy salió **ventas totales $130 y venta neta −$130**, y después $0 al volver a cobrarla.

### Causa
`sale_return` no tiene día de negocio. Los reportes ponían la devolución en su `occurred_at` (hoy), mientras la venta contaba en `sale.business_at` (ayer). La regla de E1-68 (ADR 0100) solo oculta una venta cancelada si la devolución cae en el mismo periodo; aquí caían en días distintos, así que ayer conservó +$130 y hoy restó −$130.

## Decisiones

### Una devolución de una captura atrasada cuenta en el día de esa captura
- El momento de una devolución es su `occurred_at`, llevado al `business_day` de su sesión de caja cuando esa sesión es una captura atrasada, conservando la hora del día (`returnMomentSql`, `RETURN_IN_RANGE`). Así «Resumen», «Ventas del día», el estado de resultados y el reporte diario ponen venta y devolución en el mismo día y la regla de ADR 0100 vuelve a aplicar: ayer queda limpio y hoy no tiene negativo.
- El SQL usa un desfase fijo de −6 h: la Ciudad de México no tiene horario de verano desde 2022 (ADR 0060).
- Una devolución hecha en vivo un día posterior sigue contando ese día como devolución (ADR 0100 sin cambio).

### Mover una venta es un registro nuevo, nunca una edición
- Tabla local `sale_day_move` (migración local 38): venta, día de origen y destino, momento (`business_at`, la misma hora en el nuevo día), quién, quién autorizó, motivo (1 a 200 caracteres) y cuándo. Solo se agrega: triggers impiden editar o borrar un movimiento y mover una venta que no esté cobrada. La venta y los cortes nunca cambian.
- Vale el **último** movimiento. Para leerlo rápido, un trigger mantiene `sale_day_current` (una fila por venta movida, llave primaria); es un índice derivado de los movimientos, no lo escribe el código.
- Todo reporte por día lee el momento efectivo: último movimiento, si no el día de la captura atrasada, si no el cobro (`saleMomentSql`). La lista `IN` no correlacionada se arma una vez por consulta, así que una venta nunca movida casi no cuesta: un año de «Resumen» sigue bajo 300 ms.

### Quién, a dónde y qué no se mueve
- El dueño, o una cajera con el PIN del dueño (ADR 0047); cada movimiento y cada rechazo quedan en la bitácora (`sale.day_moved`, `sale.day_move_denied`).
- Destino: hoy o un día de la ventana de captura atrasada (E1-60), nunca el día en que ya cuenta ni el futuro.
- **Una venta con devolución (parcial o total) no se mueve:** su reembolso ya se contó en su día y mover solo la venta dejaría un día negativo.

### Regla del efectivo
- **El dinero se queda en la sesión de caja que lo cobró**, que es el cajón que lo tiene. Ningún efectivo esperado ni ningún corte cambia, aunque uno de los días ya esté cortado. Solo cambian «Resumen», «Ventas del día» y el estado de resultados de ambos días. La pantalla lo explica antes de confirmar y marca los días que ya tienen corte.

### Pantalla
- En «Ventas», cada venta cobrada sin devoluciones tiene «Mover a otro día»: elegir el día (con «ya tiene corte» cuando aplica), ver el impacto (cuánto baja un día y sube el otro, y que el corte no cambia), escribir el motivo y, si es cajera, el PIN del dueño.
- «Ventas del día» marca la venta «Movida de otro día» y dice desde cuándo.

### Núcleo
- Nueva operación `sale.day_moved` en el contrato (moveId, saleId, fromDate, toDate, movedBy, authorizedBy, reason), en la misma transacción que el movimiento local.
- `V29__create_sale_day_move.sql`: tabla con `tenant_id` y RLS, solo agregar (`REVOKE UPDATE, DELETE`). El registrador la guarda una vez por `moveId`, y manda a cuarentena una venta desconocida, un movimiento al mismo día o a un día posterior al movimiento.
- `SaleLookup` (ventas por día, venta) y la factura global leen el día del último movimiento. Una venta ya incluida en una factura no se vuelve a incluir (la regla de ADR 0080 no cambia).

## Consecuencias
- Caja 0.2.32 con la migración local 38 y el núcleo con V29.
- Un movimiento equivocado se corrige con otro movimiento.
- Con varias cajas, el movimiento viaja al núcleo; las otras cajas no lo reciben todavía porque sus reportes son locales.

## Alternativas descartadas
- **Editar `sale.business_day`:** rompe la regla de ventas inmutables y pierde quién y por qué.
- **Mover también el dinero al corte del otro día:** el efectivo esperado de un corte ya hecho cambiaría y el cajón no cuadraría.
- **Cancelar y volver a cobrar (lo que hizo el cajero):** mueve inventario y dinero dos veces y era justo lo que dejaba el negativo.
- **Buscar el último movimiento por venta en cada fila:** hacía un año de «Resumen» un tercio más lento.
