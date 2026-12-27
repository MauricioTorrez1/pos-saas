# ADR 0159: Eliminar un producto desde la revisión de productos sin costo

Estado: Aceptada · Fecha: 2026-12-27 · Concreta E1-76b. Se apoya en los ADR 0084 (dar de baja libera nombre y códigos y conserva la historia) y 0110 (colocar costo a los productos sin costo).

## Contexto
Al recorrer los productos sin costo, el dueño encuentra productos que ya no va a vender (los trajo la importación de Eleventa, se descontinuaron o eran duplicados). Hoy tiene que salir del recorrido, abrir el producto con F10 y oprimir «Dar de baja». Pidió un botón «Eliminar» en la misma revisión para decidir ahí mismo.

## Opciones
1. **Borrar el producto de verdad.** Rompe el libro de inventario y las ventas, que son inmutables y apuntan al producto. Rechazada.
2. **Una operación nueva «eliminar desde la revisión» en el proceso principal.** Duplica la regla del PIN, la bitácora, el candado de revisión, la liberación de códigos y la operación al núcleo.
3. **Reusar la baja del panel del producto (E1-62).** El botón «Eliminar» manda la misma petición `updateProduct` que el botón rojo de F10, con todo como está y `isActive: false`. El PIN, la bitácora, el candado de revisión, la liberación de códigos y la operación `product.updated` se escriben en la misma transacción del servicio de siempre.

## Decisión
- **Opción 3.** La petición la arma `retireRequestOf` (`shared/missing-costs.ts`), con la revisión que la caja leyó; el proceso principal no cambia. Sin migración ni contrato.
- **Dónde está el botón.** Un «Eliminar» rojo en cada renglón de la lista y otro en el recorrido, junto a «Saltar». Sin tecla propia, para no chocar con lo que se escribe en las cajas del costo; se llega con Tab.
- **La pregunta.** «¿Eliminar …?» dice en palabras simples que se da de baja: deja de salir en la venta y en las búsquedas, sus códigos quedan libres, no se borra nada y se reactiva desde «Dados de baja» (F6 del panel de productos). Si tiene existencia, dice cuánta y que se ajusta con F9 si ya no está en la tienda. Enter elimina y Esc vuelve.
- **PIN.** El dueño no lo necesita; una cajera escribe el del dueño dentro de la pregunta (es el mismo PIN del recorrido). Un PIN incorrecto o el bloqueo se muestran en la pregunta, que sigue abierta.
- **Después de eliminar.** El producto sale de la lista y de la vuelta, y en su lugar aparece el siguiente (el avance «N de M» baja uno), así el recorrido sigue sin volver a leer. El final de la vuelta cuenta los eliminados, y al cerrar la revisión las pantallas de atrás vuelven a leer sus cifras si se guardó un costo o se eliminó un producto.
- **Si cambió mientras se veía.** No se elimina; se carga cómo está y se vuelve a preguntar. Si ya estaba dado de baja, solo sale de la lista.

## Consecuencias
- Una sola regla para dar de baja: lo que cambie en E1-62 aplica aquí sin tocar la revisión.
- El dueño limpia el catálogo heredado de Eleventa mientras pone costos, sin perder ventas ni historia.
- Pruebas: 4 Vitest de la revisión, 1 Vitest del proceso principal (sale de la lista, libera el código, una entrada en la bitácora y una operación en la cola) y 1 Playwright.
