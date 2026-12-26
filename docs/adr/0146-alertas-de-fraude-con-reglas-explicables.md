# ADR 0146: Alertas de fraude con reglas explicables contra lo normal de cada negocio

Estado: Aceptada · Fecha: 2026-12-25 · Concreta F4-09. Se apoya en los ADR 0011 (dinero en enteros), 0035 (RLS por negocio), 0038 (bitácora), 0052 (correo del corte), 0112 (revisión de cortes) y 0142 (permisos solo del dueño).

## Contexto
El dueño quiere enterarse de patrones sospechosos sin revisar a mano cada corte. El núcleo ya recibe de las cajas las devoluciones (con quién la pidió), los cortes (esperado contra contado, y sus revisiones), los cambios de precio (quién y quién autorizó), los retiros de efectivo y el momento de cada venta. **No** recibe tickets cancelados antes de cobrar, aperturas de cajón ni precios tecleados a mano por renglón: esas reglas quedan para cuando la caja los suba.

Una tlapalería familiar vende distinto a otra: un umbral fijo ("más de 5 devoluciones") inunda a una y nunca avisa a otra. Tampoco se quiere un modelo de ML: el dueño debe poder leer por qué saltó cada alerta.

## Opciones
**Cómo decidir qué es raro**
1. Umbrales fijos. Fáciles, pero ciegos al tamaño del negocio.
2. Un modelo de anomalías. Difícil de explicar y necesita mucha historia.
3. **Reglas pequeñas que comparan a cada persona con lo normal del propio negocio**, con un mínimo de datos antes de opinar y umbrales que el dueño ajusta.

**Cuándo correr**
1. Un trabajo programado que recorre todos los negocios. Con RLS forzada el núcleo no puede listar negocios sin uno fijado, y abrir una excepción solo para esto debilita el aislamiento.
2. **Tras cada sincronización:** `POST /sync/push` publica `RegisterDataReceived` (en memoria, no en el *outbox*) y una ronda cada 10 min (`fraud-alerts.evaluate-every`) evalúa los negocios que subieron algo. Las reglas solo leen lo que suben las cajas, así que un negocio sin datos nuevos no tiene nada nuevo que encontrar. Si el núcleo se reinicia, el siguiente lote vuelve a apuntar al negocio. El dueño también puede pulsar «Revisar ahora» (`POST /fraud-alerts/evaluate`).

## Decisiones
- **Opción 3 y opción 2.** Cuatro reglas, en `core/alerts` (módulo nuevo de Spring Modulith):
  - `return_spike` · **Devoluciones fuera de lo normal:** una persona registró en 7 días al menos `returnSpikeMinCount` (3) devoluciones y al menos `returnSpikeMultiplierPct` (300 %) de su promedio semanal de las 8 semanas anteriores. Ese promedio nunca baja de 0.5 por semana, para que una devolución tras ninguna no cuente como "infinitas veces más". Solo juzga a quien tuvo 20 ventas o más en esas 8 semanas.
  - `cut_shortage` · **Faltantes repetidos en el corte:** una persona cerró en 14 días `cutShortageMinCount` (3) cortes o más con faltante de efectivo de al menos `cutShortageMinCents` ($50), y su proporción de cortes con faltante es al menos el doble de la del negocio en los 60 días anteriores. Cuenta la última revisión del corte (ADR 0112): un corte corregido se juzga por lo corregido. Espera a que el negocio tenga 10 cortes en esos 60 días.
  - `price_drop` · **Bajada fuerte de precio sin el dueño:** un cambio de precio de al menos `priceDropMinPct` (30 %) donde ni quien lo hizo ni quien lo autorizó es dueño. Mira los cambios recibidos en los últimos 3 días, para no perder los de una caja que estuvo sin internet. Hoy la caja pide el PIN del dueño para cambiar un precio (`price.change`), así que esta regla es una defensa: salta si un rol personalizado o una caja futura deja cambiar precios a otra persona.
  - `off_hours` · **Movimientos a deshoras:** ventas, devoluciones o retiros de efectivo de los últimos 2 días a una hora del día que tuvo menos de `offHoursMaxShareBp` (1 %) de las ventas de las 8 semanas anteriores (hora de la Ciudad de México). Espera a 200 ventas en esas semanas. Una alerta por día.
- **Sin inundaciones:** cada hallazgo tiene una llave única (`rule:sujeto:periodo`, semana ISO, día o el id del cambio) con `ON CONFLICT DO NOTHING`, así dos evaluaciones simultáneas guardan uno; una regla calla 7 días sobre el mismo sujeto; y un negocio recibe a lo más `dailyCap` (10) alertas nuevas por día de negocio.
- **Explicación en español con los números del negocio** (`summary` y `explanation`) y la evidencia en `evidence` (jsonb): las cifras y cada venta, devolución, corte, retiro o cambio de precio involucrado con su id, momento, monto y una etiqueta. El panel no tiene aún páginas de venta ni de corte, así que el detalle de la alerta lista esos registros con folio, momento y montos (con ancla propia) y un cambio de precio enlaza a su producto en el catálogo.
- **Tablas** `fraud_alert` y `fraud_alert_setting` (V45), con `tenant_id` y RLS forzada. Una alerta no se borra (`REVOKE DELETE`): se marca `acknowledged` (revisada) o `dismissed` (descartada) una sola vez, con nota opcional; después responde 409. Los umbrales viven en una fila por negocio que se crea al primer cambio; sin fila valen los de fábrica, con los mismos límites en el código y en `CHECK`.
- **Permiso nuevo `fraud.alert.manage`, solo del dueño** (ADR 0142): las alertas hablan del personal; un encargado no debe leer las suyas ni descartarlas. Revisar y cambiar umbrales queda en la bitácora (`fraud_alert.acknowledged`, `fraud_alert.dismissed`, `fraud_alert.settings.changed`).
- **Correo:** se reutiliza el canal del corte (ADR 0052): el mismo `EmailSender`, `tenant.owner_email` y `reporting.default-recipient`; ningún secreto nuevo. Tras cada evaluación se manda un solo correo con las alertas abiertas no enviadas del último día, con una llave de idempotencia que depende del conjunto. Sin llave del proveedor o sin destinatario, las alertas quedan solo en el panel; el dueño puede apagar el correo.

## Consecuencias
- Una alerta es una señal, no una prueba; el texto lo dice. Los umbrales de fábrica son conservadores y el dueño los ajusta en «Alertas → Umbrales».
- Una regla nueva es una clase que implementa `FraudRule`, un valor en el `CHECK` de `fraud_alert.rule` y su texto en el panel.
- Cuando la caja suba cancelaciones, aperturas de cajón o precios a mano por renglón, cada uno se vuelve una regla más con el mismo patrón de línea base.
- Si un hallazgo crece después de guardado (más ventas a deshoras el mismo día), la alerta no se actualiza: la llave lo guarda una vez y el detalle muestra lo que había al encontrarla.
