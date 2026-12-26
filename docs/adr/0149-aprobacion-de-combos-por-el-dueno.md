# ADR 0149: El dueño aprueba o descarta los combos sugeridos

Estado: Aceptada · Fecha: 2026-12-25 · Concreta F5-08. Se apoya en los ADR 0011 (dinero en enteros), 0023 (IVA incluido, separado una vez por línea), 0110 (productos sin costo), 0134 (combos por pares y filtro de margen), 0136 (margen mínimo del dueño), 0141 (reglas de promoción), 0143 (medición de resultados), 0144 (reglas versión 2 y repartidor de descuentos) y 0145 (panel de promociones).

## Contexto
La pestaña «Combos» de «Análisis» ya muestra los pares que se compran juntos y hasta cuánto puede bajar cada uno sin romper el margen mínimo (ADR 0134 y 0136), pero el dueño no podía hacer nada con ellos. Las reglas versión 2 ya traen `bundle_price` (ADR 0144) y la caja 0.2.44 ya las cobra. Faltaba el paso del medio: que una sugerencia aprobada se vuelva una regla activa, con el núcleo como última palabra sobre el margen, y que una sugerencia rechazada deje de estorbar. F5-09 (ADR 0143) además necesita saber qué esperaba cada sugerencia para compararlo con lo que pasó.

Dos hechos condicionan el diseño:
- La analítica mide el margen sobre lo **cobrado antes de IVA** en la ventana (promedio de lo vendido). Una regla `bundle_price` lleva el precio **con IVA**, como todo precio del catálogo, y la caja reparte el descuento entre las líneas por residuo mayor y separa el IVA de cada una.
- Un producto puede ser exento y el otro de 16 %, así que «quitar el 16 %» al precio del combo daría un margen equivocado.

## Opciones
**Dónde se valida el margen**
1. Solo en el panel, con las cifras de la analítica. El navegador puede mandar cualquier cosa y la analítica usa el precio promedio, no el de hoy.
2. **En el núcleo, con el catálogo de hoy**, cobrando el combo exactamente como la caja: residuo mayor e IVA por línea.

**Cómo se liga la regla con su sugerencia**
1. Campos nuevos en `promotion_rule`. Mezcla la regla, que viaja a las cajas, con datos que solo usa el panel.
2. **Tabla aparte `combo_decision`**, con el mismo id que la regla. También guarda los descartes, que no tienen regla.

**Cómo se descarta**
1. Para siempre. Un par que hoy no conviene puede convenir en otra temporada.
2. **Por un periodo que elige el dueño** (30, 90 o 180 días; el núcleo acepta de 1 a 365).

## Decisiones
- **Opción 2 en los tres casos.** Tabla `combo_decision` (V48) con `tenant_id`, RLS forzada, UUIDv7 del cliente como llave, el par en el orden de la analítica (`product_a < product_b`), `decision` (`approved` o `dismissed`), `promotion_rule_id` (el mismo id), `suggested_on` (el `as_of` de `/combos`, que es `summary.window.end`), `expected_lift`, `expected_attach_rate` (la mayor de las dos confianzas) y `expected_baskets_together`, más el precio, el margen mínimo y el margen al aprobar, la vigencia, y en un descarte `dismiss_days` y `dismissed_until`. Gana la decisión más nueva del par.
- **Endpoints, todos con `promotion.manage` (solo el dueño):** `GET /promotions/combos/quote?products=a,b`, `GET /promotions/combos/decisions`, `POST /promotions/combos/approvals` y `POST /promotions/combos/dismissals`. Repetir una decisión con el mismo id y los mismos datos responde 200 con lo guardado; con otros datos, 409 `decision_conflict`. Cada una queda en la bitácora (`promotion.combo.approved` o `.dismissed`, con la sugerencia y el margen).
- **El margen, en enteros y como cobra la caja (`ComboMargin`).** Una unidad base de cada producto. El precio normal es la suma de las líneas con IVA; el descuento se reparte con `DiscountDistribution` y a cada línea se le separa su IVA con `LineTotals.fromTaxIncluded`; lo que queda antes de IVA se compara con el costo actual (`unit_cost_e6`, cada producto redondeado al centavo y luego sumado, como la analítica). Pasa si lo neto llega a `costo × 10000 / (10000 − mínimo)` redondeado hacia arriba, el mismo límite del ADR 0134: el límite exacto pasa y un centavo menos no. Una prueba compara lo neto con lo que calcula `PromotionEvaluator` en cada precio, con tasas mezcladas.
- **Cotización.** El núcleo da el precio normal, el costo, el mínimo vigente, el **precio más bajo con IVA que respeta el margen** (búsqueda binaria sobre los centavos) y una sugerencia: la mitad entre ese precio y el normal, bajada a peso entero. El panel la pone en el formulario; el dueño la cambia.
- **Rechazos (422, nada cambia):** `unknown_cost` con los productos sin costo (nunca se valúan en cero, ADR 0110), `below_minimum_margin` con `lowestPriceCents`, `no_discount` si el precio no es menor que el normal, `combo_already_approved` si el par ya tiene una regla sin archivar, `unknown_product`, `missing_price`, `invalid_pair`, `invalid_price`, `invalid_suggestion` (sin día, del futuro, lift ≤ 0 o tasa fuera de 0 a 1), `invalid_days`, `invalid_id` y los códigos compartidos de la regla (por ejemplo `invalid_validity`).
- **La regla.** Versión 2, `Combo: A + B` con los nombres en orden alfabético en español (empate por id; antes seguía el orden de los UUID, que entre dos productos creados en el mismo milisegundo depende de sus bits aleatorios, así que el mismo par podía nombrarse distinto), recortado a 120 caracteres, activa, prioridad 100 (gana un empate a una regla hecha a mano, que trae 10), no acumulable, `target` de los dos productos, `minQuantityMilli: 0` y `bundle_price` con una unidad de cada uno. Se crea con `PromotionRules.create` en la **misma transacción** que la decisión, así que entra al feed de las cajas y a la bitácora igual que una regla del panel.
- **Panel.** Cada combo de la pestaña trae «Aprobar como promoción» (lleva el par y la sugerencia en el enlace) y «Descartar» con 30, 90 o 180 días. La página `/analytics/combos/approve` muestra el aviso de versión de caja de las promociones (ahora **0.2.44**, la primera que cobra reglas versión 2), el precio normal, el mínimo y el precio más bajo permitido, y el formulario con el precio sugerido, el día de inicio (hoy) y el final (en 30 días, opcional). Un par aprobado dice «Ya es promoción»; uno descartado se oculta y se cuenta. Si el núcleo no da las decisiones, todos los combos se ven sin decidir.
- **F5-09 no cambia.** La medición de combos se reconstruye con `suggested_on` (ADR 0143): con `GET /promotions/combos/decisions` la vista de resultados obtiene el día y lo esperado de cada regla aprobada, y la medición de promociones ya usa el id de la regla, que es el mismo de la decisión.

## Consecuencias
- Positivas: ningún combo se activa bajo el margen del dueño con los costos de hoy, aunque el navegador mande otra cosa; cada promoción de combo sabe de qué sugerencia salió y qué se esperaba de ella; un combo descartado deja de estorbar sin perderse para siempre.
- Negativas: el precio normal del núcleo es el del catálogo de hoy y la analítica muestra el promedio cobrado, así que pueden diferir un poco; una regla aprobada se cambia o se archiva en «Promociones», no desde la pestaña; la analítica todavía no lee `combo_decision` (lo hará la vista de resultados del panel).
- Lo que se mide: cuántos combos se aprueban y se descartan, con qué margen, y, con F5-09, si los aprobados sostuvieron lo esperado.
