# ADR 0112: Confirmar el conteo, corregir un corte y anularlo para rehacerlo

Estado: Aceptada · Fecha: 2026-12-16 · Concreta E1-78. Se apoya en los ADR 0029 (sesiones de caja), 0047 (PIN del dueño), 0078 (sesiones por día y captura suplementaria), 0099 (ticket del corte) y 0105 (actualizar sin perder datos).

## Contexto
El dueño pidió: en «Cortes anteriores», poder **modificar** cortes de hasta 7 días (solo el dueño); que al hacer el corte la caja **pregunte si el conteo es correcto** (billetes, transferencias y tarjeta) y deje volver a contar; y poder **borrar un corte** (de hoy o anterior, hasta 7 días) **y volverlo a hacer**.

Hoy un corte es inmutable: `cash_cut` tiene triggers que impiden editarlo o borrarlo, una sesión cerrada nunca cambia (`cash_session_freezes_once_closed`) y cada sesión tiene un solo corte (`session_id UNIQUE`).

## Decisiones

### 1. Confirmar el conteo antes de cerrar
- Al oprimir F2 en el conteo, la caja ya no cierra: lee el estado fresco de la caja y muestra **«¿El conteo es correcto?»** con efectivo, tarjeta y transferencias, contado contra esperado.
- «Sí, cerrar» (F2) hace el corte; «Volver a contar» (Esc) regresa al conteo **con lo que ya se escribió**.
- Si algo no cuadra, el aviso es rojo (`role="alert"`), dice cuánto falta o sobra y el motivo de la diferencia se pide ahí mismo. La cajera ya veía lo esperado cuando el corte no cuadraba (E1-23), así que mostrarlo en la confirmación no revela nada nuevo; el conteo sigue siendo a ciegas hasta ese momento.

### 2. Corregir y anular son revisiones de solo agregar
- Tabla local `cash_cut_revision` (migración local 41): corte, tipo (`correction` o `redo`), contado nuevo (efectivo, tarjeta, transferencias), contado anterior, billetes (solo en `redo`), motivo obligatorio (1 a 200), quién, quién autorizó y cuándo. Triggers impiden editarla o borrarla.
- **Nada se borra.** El corte original queda tal cual en `cash_cut` y se sigue leyendo; la vista `cash_cut_current` da el contado vigente: el de la **última** revisión, o el original.
- El **esperado nunca cambia**: sale de las ventas y movimientos de la sesión, que está cerrada y congelada. Corregir o rehacer solo cambia lo contado.
- **Corregir** (F6 en «Cortes anteriores»): el dueño escribe los tres totales correctos y el motivo. El corte queda «Corregido».
- **Anular y rehacer** (F7): el corte se marca «Anulado» y se vuelve a contar desde cero, billete por billete, con la misma confirmación del punto 1. La anulación y el nuevo conteo se guardan **en una sola transacción**: nunca queda un día sin corte a medias. El corte queda «Anulado y rehecho».
- Se puede revisar varias veces; vale la última. «Cortes anteriores» muestra todas las versiones (original y cada revisión) con quién, cuándo, por qué y los montos.

### 3. Quién y hasta cuándo
- Solo el dueño: si está en sesión aprueba por estar ahí; una cajera necesita su PIN (ADR 0047, `OwnerGate`). Los rechazos quedan en la bitácora (`cash_cut.revision_denied`).
- Solo cortes cuyo día de caja es de los **últimos 7 días** (hoy incluido). Un corte más viejo se ve y se reimprime, pero no se revisa.
- Cada revisión va a la bitácora (`cash_cut.corrected` o `cash_cut.voided_and_redone`) con antes, después y motivo.

### 4. Por qué no se reabre la sesión
Reabrir la sesión para seguir vendiendo en ella obligaría a:
- romper la regla «una sesión cerrada nunca cambia» (ADR 0029);
- reconstruir `cash_cut` para quitar `session_id UNIQUE`, una reconstrucción de tabla con llaves foráneas activas que ADR 0105 desaconseja en una caja en uso;
- y chocaría con la caja que se abrió **después** del corte: si hoy se cortó a mediodía y ya se abrió otra caja del mismo día, no puede haber dos abiertas del mismo día y tipo.

**Comportamiento seguro elegido:** rehacer un corte cuenta otra vez **solo los movimientos de su propia sesión**. Las ventas hechas después del corte están en otra sesión y no se tocan, ni su corte. Si al rehacer se descubre una venta o un gasto que no se registró:
- de hoy: se registra en la caja abierta del día (o se abre una nueva);
- de un día pasado: se usa la captura suplementaria de ese día (E1-60, E1-61), que suma con su corte.

### 5. Ticket, lista y reportes
- El ticket (impresión, reimpresión y PDF) muestra la **última versión** y una nota: «CORTE CORREGIDO» o «CORTE ANULADO Y REHECHO», fecha, quién, motivo y el conteo original. Un `redo` imprime sus billetes; una corrección no imprime billetes porque ya no suman al total corregido.
- La lista de cortes, la suma de un corte suplementario con su original y el reporte del negocio (cortes con diferencia) leen `cash_cut_current`.
- Las ventas, devoluciones y movimientos de efectivo **nunca** se tocan.

### 6. Núcleo y correo
- Nueva operación `cash_cut.revised` en el contrato (revisionId, cutId, sessionId, kind, counted, previousCounted, denominations, reason, revisedBy, authorizedBy), en la misma transacción que la revisión local, con llave de idempotencia propia.
- `V30__create_cash_cut_revision.sql`: tabla con `tenant_id` y RLS, solo agregar. El registrador la guarda una vez por id, la escribe en la bitácora y manda a cuarentena una revisión de un corte que el núcleo no tiene.
- **Correo del corte (E1-24):** el corte original se sigue enviando igual. El reporte que aún no salió lee el contado vigente del núcleo; uno que ya salió **no se reenvía**: quien corrige es el dueño, que es quien recibe el correo. Un aviso por correo de cada corrección queda como pendiente.

## Consecuencias
- Caja con la migración local 40 y núcleo con V30. Nada existente se reescribe: la actualización solo agrega una tabla, sus triggers y una vista (ADR 0105).
- Un corte equivocado se arregla sin perder el original ni lo que pasó después.
- Rehacer no deja agregar ventas a la sesión vieja; para eso sigue la captura suplementaria.

## Alternativas descartadas
- **Editar `cash_cut`:** pierde el original y quién lo cambió; los triggers lo impiden a propósito.
- **Insertar un corte nuevo para la misma sesión:** choca con `session_id UNIQUE` y exige reconstruir la tabla.
- **Reabrir la sesión:** ver punto 4.
- **Anular sin rehacer en el mismo paso:** dejaría días sin corte vigente, y el núcleo y el correo tendrían que entender un estado intermedio.
- **Esconder lo esperado en la confirmación a la cajera:** ya lo veía al no cuadrar; ocultarlo solo haría que volviera a contar sin saber qué buscar.
