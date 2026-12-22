# ADR 0121: El núcleo guarda los productos de la caja, con su costo y su existencia inicial

Estado: Aceptada · Fecha: 2026-12-21 · Cierra el hueco de datos del ADR 0119. Implementa las «reglas para el servidor» de los ADR 0057 (alta de productos en la caja) y 0058 (panel de modificación). Se apoya en los ADR 0011 (dinero y cantidades en enteros), 0031 y 0049 (el inventario es un libro y el costo promedio se recalcula), 0035 (RLS por negocio), 0040 (cuarentena) y 0119 (rol `pos_analytics`).

## Contexto
La caja manda `product.created` con el costo que tecleó el dueño (`unitCostE6`) y la existencia inicial (`initialStock`), y `product.updated` con cada cambio de costo, nombre, IVA, unidad, estado y códigos. El núcleo **no tenía un *recorder*** (el componente que guarda cada tipo de operación) para ninguna de las dos: las dejaba en cuarentena como «un tipo que no conoce». Por eso la analítica que lee el núcleo (ADR 0119) no veía los productos creados en la caja, tomaba el costo de la última entrada y subestimaba la existencia.

## Decisiones

### Un *recorder* para `product.created` y `product.updated`
- `RegisterProductRecorder` (módulo de catálogo) maneja los dos tipos. La llave `opId` de la sincronización ya vuelve duplicada una operación repetida antes de llegar aquí, así que reenviar un lote **nunca** crea un producto, una entrada o un costo dos veces.
- **Alta:** el producto se crea con el **id que le dio la caja**, la `opId` como llave de idempotencia, el precio, el IVA, los códigos y el **momento en que se creó en la caja** (`created_at`), no el momento en que llegó. Un producto inactivo no conserva códigos (van al historial, como en el panel). Publica su evento, su entrada de bitácora y su cambio en el *feed* para que las otras cajas lo bajen.
- **Edición:** aplica cada campo que viene en `changes`. Si el valor anterior que dice la caja no es el del núcleo, **se aplica igual** (la caja es la que vende) y el campo queda anotado en `product_register_change.discrepancies` para la revisión de E1-19. La `changeId` es la llave: la misma edición bajo otra operación va a cuarentena.
- **A cuarentena, nunca se pierde:** un código que ya es de otro producto, un producto que ya existe con ese id, una edición de un producto que el núcleo aún no tiene, o un cambio de unidad de un producto con movimientos (ventas, entradas, ajustes o presentaciones). El dueño la resuelve desde la revisión.
- Las operaciones que quedaron en cuarentena **antes** de esta versión se pueden aceptar desde la revisión (E1-19): pasan por este mismo *recorder*.

### El costo, con la escala del ADR 0011
- `product.unit_cost_e6` (`bigint`, millonésimas de peso, antes de IVA) guarda el costo actual. **Nulo** mientras nadie teclea uno: un costo faltante nunca es cero.
- `product_cost_history` guarda cada costo, solo se agrega (disparador `reject_modification`), con el anterior, el nuevo, quién y cuándo lo cambió en la caja. Así un margen del mes pasado puede usar el costo del mes pasado.

### La existencia inicial es un movimiento, nunca una columna
- `initialStock` se escribe como una entrada `opening_balance` de `stock_receipt`, con la `opId` de la operación, la cantidad en milésimas y el momento del alta. La existencia **siempre** se calcula del libro.
- Una existencia inicial **sin costo** es existencia sin costo: V34 permite `unit_cost_e6` nulo **solo** en `opening_balance` (restricción `stock_receipt_purchase_has_a_cost`). El cálculo del costo promedio ya trataba un costo nulo como «se valúa al promedio que hay», y sin promedio queda sin costo.

### Seguridad
- Las dos tablas nuevas llevan `tenant_id`, RLS forzada con la política de siempre, y `pos_app` no puede editarlas ni borrarlas.
- `pos_analytics` recibe `SELECT` sobre `product_cost_history`; `product_register_change` no se le otorga porque la analítica no necesita las ediciones. La columna nueva de `product` ya la ve porque el permiso es sobre la tabla. La prueba del núcleo que fija esa lista se actualizó.

### Analítica
- `PostgresSalesSource` toma el **costo tecleado**, si no el de la última entrada con costo, si no nulo: exactamente lo que hace `RegisterSqliteSource`. La existencia inicial entra al libro de inventario por `stock_receipt`, como ya leía la consulta.
- La prueba de paridad suma un costo tecleado que gana sobre la entrada inicial y una existencia inicial sin costo; los dos adaptadores siguen dando los mismos *frames*.

## Alternativas descartadas
- **Guardar la existencia como columna de `product`:** rompe la regla de que la existencia se calcula del libro.
- **Un `stock_movement` de tipo `opening_balance`:** `stock_receipt` ya tenía ese origen y es lo que valúa el costo promedio; un segundo lugar para lo mismo duplicaría reglas.
- **Que la analítica lea `raw_operation`:** le daría acceso a todos los *payloads* (ADR 0119).

## Consecuencias
- La migración **V34** dispara el workflow de despliegue del núcleo, que **espera la aprobación del dueño**.
- Los reportes desde el núcleo tendrán el mismo costo y la misma existencia que la caja, salvo `is_sample`, que sigue sin sincronizarse.
- Después de desplegar, el dueño debe revisar la cuarentena: las altas y ediciones viejas se aceptan desde ahí, en orden.
