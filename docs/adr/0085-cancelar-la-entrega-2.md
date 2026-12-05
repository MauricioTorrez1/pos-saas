# ADR 0085: Se cancela la Entrega 2 (terminal de tarjeta integrada)

Estado: Aceptada · Fecha: 2026-12-05 · Reemplaza la parte del ADR 0012 que ponía la terminal integrada en la Entrega 2. Confirma el ADR 0028 (tarjeta tecleada con folio) como la forma definitiva de cobrar con tarjeta.

## Contexto
El dueño dijo: «Cancelar la entrega 2 Terminal de tarjeta integrada, prefiero que los trabajadores tecleen la cantidad manualmente.»

La Entrega 2 (E2-01 a E2-09, 34 h) conectaba la caja con la terminal Mercado Pago Point Smart 2 por la Orders API: la caja mandaba el total, la terminal lo mostraba, el resultado regresaba por webhook y el núcleo avisaba a la caja por SSE, con reembolsos por API y conciliación contra los reportes de Mercado Pago. Desde E1-12 (ADR 0028) la tienda cobra con tarjeta así: el cajero teclea el monto en la terminal en su modo normal (`STANDALONE`), la terminal cobra y la caja guarda el pago como `card_manual` con el folio del voucher. Con eso la tienda ya salió de Eleventa (E1-38) y opera sin problemas.

## Decisión
**Se cancelan las nueve tareas de la Entrega 2.** No se construyen el cliente de Mercado Pago Point, `POST /card-orders`, el webhook de `orders`, los avisos por SSE, el estado `card_pending`, los reembolsos por API ni la conciliación con los reportes de Mercado Pago.

- **La tarjeta sigue tecleada para siempre** (E1-12, ADR 0028): el cajero teclea la cantidad en la terminal, cobra, y captura el folio en la caja. La venta nunca espera a un proveedor externo, funciona igual con o sin internet y los datos de la tarjeta nunca entran al sistema.
- **Las devoluciones con tarjeta** siguen como en E1-15 (ADR 0030): regresan por el mismo medio, y el reembolso en la terminal lo hace el cajero en la propia terminal.
- **La máquina de estados de la venta no cambia** (ADR 0025): `card_pending` nunca se construyó y deja de estar planeado.
- **Los requisitos RF-041 a RF-045 quedan cancelados**; RF-016 (tarjeta tecleada) es el único requisito de cobro con tarjeta en la caja.
- **En los documentos** la Entrega 2 aparece como «Cancelada»: sus fichas se conservan como historia, pero no cuentan en los totales de tareas ni de horas que faltan.

## Dependencias revisadas
Se revisaron las fichas de las fases 2 a 5:

- **F4-01 (Alta de negocio)** dependía de E2-09 solo porque el plan ponía el SaaS después de la Entrega 2. Ahora depende de E1-38: la tienda ya opera con el sistema.
- **F4-08 (Credenciales por negocio)** sigue igual: conecta el Mercado Pago de cada negocio para los links de pago (F3-05) y las suscripciones (F4-04), no para una terminal.
- **F3-05 (Link de pago)** usa Checkout Pro, no la terminal, y no dependía de E2.
- **F2-03 (Complementos de pago)** y **F2-10 (Abonos)** reciben pagos con tarjeta tecleada como cualquier otro pago; no necesitan la terminal integrada.
- Ninguna otra ficha depende de E2.

## Consecuencias
- Se ahorran 34 h del plan y una integración externa con webhooks, firmas, SSE y estados asíncronos, que eran el mayor riesgo técnico de la caja (riesgo «la terminal no acepta cobros tecleados en modo PDV», que deja de existir).
- Sigue el riesgo humano de teclear mal el monto en la terminal. Se mitiga como hoy: la caja muestra el total a cobrar en grande, el folio es obligatorio y el corte compara los pagos con tarjeta contra el cierre de la terminal.
- No hay conciliación automática con Mercado Pago. Si el dueño la necesita más adelante, se planea como una tarea nueva que lea el reporte de liquidaciones, sin integrar la terminal.
- `CardTerminal` en la caja se queda con su implementación tecleada; la implementación `MercadoPagoTerminal` no se escribe.

## Alternativas descartadas
- **Posponer la Entrega 2 sin cancelarla.** Seguiría contando 34 h que el dueño ya dijo que no quiere y confundiría el orden de las siguientes fases.
- **Integrar solo la conciliación (E2-08).** Sin órdenes creadas por el sistema no hay una llave que cruce venta y pago; el folio tecleado no basta para un cruce confiable. Si hace falta, será una tarea nueva con su propio diseño.
