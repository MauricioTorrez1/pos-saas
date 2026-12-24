# ADR 0136: Margen mínimo del dueño en el núcleo y combos en el panel

Estado: Aceptada · Fecha: 2026-12-24 · Concreta F5-21 y resuelve dos pendientes del ADR 0134 («pantalla de combos en el panel» y «guardar el margen mínimo en el núcleo»). Se apoya en los ADR 0011 (dinero en enteros), 0042 (permisos por endpoint), 0093 (ajustes del negocio sin fila hasta el primer cambio), 0110 (productos sin costo), 0133 (analítica privada) y 0134 (combos y filtro de margen).

## Contexto
La analítica ya propone combos por pares (`GET /combos`) y oculta los que rompen un margen mínimo que recibe por consulta (`min_margin_bp`, 15 % por omisión). Faltaba que el dueño viera esos combos y que el margen fuera **suyo**: guardado una vez, el mismo cada vez que abre la pantalla y el mismo que el núcleo usará al aprobar una sugerencia (F5-08). Alrededor de 34 % de la venta no tiene costo, así que muchos pares no tienen margen conocido y el dueño debe saber cuántos y qué hacer.

## Opciones
**Dónde vive el margen**
1. **En la analítica** (tabla propia o archivo). La analítica lee con un rol de solo lectura (ADR 0119) y no debería escribir reglas de negocio; además F5-08 lo necesita en el núcleo.
2. **En el núcleo, tabla de ajustes de precios por negocio**, como los ajustes de facturación (ADR 0093). El panel lo lee y se lo pasa a la analítica en cada consulta.
3. **En el navegador o en la URL.** Se perdería al cambiar de equipo y no quedaría en la bitácora.

**Qué ver de los combos sin costo**
1. Solo el conteo (`summary.left_out.unknown_cost`).
2. **El conteo y la lista marcada (`include_unknown_cost=true`)**, para que el dueño sepa a qué productos les falta el costo.

## Decisiones
- **Opción 2: tabla `pricing_setting` (V39)** con `tenant_id` como llave, `min_margin_bp integer` entre 0 y 9000 (el mismo rango que la analítica), `updated_by` y `updated_at`, con RLS forzada. Un negocio sin fila usa 1500 (15 %); no hay que sembrar nada al crear un negocio.
- **`GET` y `PUT /pricing/settings`** con cuerpo `{ "minMarginBasisPoints": 1500 }`, en el módulo de catálogo (donde viven los precios). Permiso nuevo **`pricing.settings` solo para el dueño**, también para leer: el margen dice cuánto gana la tienda. Un valor fuera de rango o ausente responde 422 `invalid_setting` y no cambia nada; guardar el mismo valor no escribe ni audita. Cada cambio queda en la bitácora como `pricing.settings.changed` con el valor anterior y el nuevo. El contrato del endpoint es la tabla de `EndpointPermissions` y `docs/permisos.md` (el repositorio no tiene un archivo OpenAPI; la prueba `PermissionMatrixTest` mantiene ambos iguales).
- **El panel lee el margen y lo manda en cada consulta** (`/combos?min_margin_bp=…&include_unknown_cost=true`). La analítica **no cambia**. Si el núcleo no responde, la pantalla usa el 15 % y lo dice.
- **El dueño teclea un porcentaje** (`15`, `17.5`, `12,25`) que se convierte a puntos base dígito por dígito, sin pasar por `float`; el texto muestra los puntos base sin ceros de sobra. Soporte, confianza y lift sí son proporciones decimales (no dinero).
- **Pestaña «Combos» en «Análisis»** (F5-19): el formulario del margen arriba (también cuando la analítica no puede correr), cifras de combos sugeridos, tickets, fuera por margen y sin costo, y una tarjeta por combo con las tres medidas en español sencillo («se compraron juntos en 10 tickets», «de los tickets con A, el 75 % también llevó B», «5 veces más de lo que daría la casualidad», usando la dirección de confianza más fuerte), el precio actual sin IVA (la suma de lo cobrado por unidad), el margen actual, el **precio más bajo que respeta el margen** y el descuento máximo.
- **Combos sin costo (opción 2):** un aviso con el conteo y la lista desplegable de esos pares, con enlace a cada producto. El costo se captura en la caja (Inventario → «Productos sin costo», Mayús F1, ADR 0110), porque el panel todavía no edita costos; el aviso lo dice así en lugar de enlazar a una pantalla que no lo permite.
- **Estados:** sin `PANEL_ANALYTICS_API_URL` la pestaña dice «no está configurado», igual que la salud del modelo; si la analítica no tiene fuente de tickets (`combos_not_configured`) lo dice aparte; sin tickets en la ventana, el estado vacío de siempre.
- **Fuera de alcance:** aprobar un combo y volverlo regla (F5-08), que validará el mismo mínimo en el núcleo.

## Consecuencias
- Positivas: un solo margen por negocio, auditado y aislado por RLS, que la analítica respeta hoy y el núcleo podrá validar mañana sin otra migración; la analítica no se tocó.
- Negativas: una consulta extra al núcleo al abrir la pestaña; el dueño tiene que ir a la caja para capturar costos.
- Lo que se mide: cuántos combos se sugieren, cuántos quedan fuera por margen y cuántos por costo desconocido, a la vista en la pestaña.
