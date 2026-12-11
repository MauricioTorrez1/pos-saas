# ADR 0105: Actualizar la caja de la tienda sin perder ni descuadrar datos

Estado: Aceptada · Fecha: 2026-12-10 · Se apoya en los ADR 0025 (reglas en triggers), 0031 (instalador NSIS por usuario) y 0076 a 0078 (días capturados y retomados).

## Contexto
La computadora de la tienda corre la caja 0.2.11 (esquema local 23) con ventas, cortes, inventario, proveedores y listas de precios reales. El dueño va a instalar 0.2.28 encima, que aplica las migraciones 24 a 36. Pidió dos cosas: que el instalador no tenga errores y que al actualizar «no descuadre nada de lo que ya está registrado». Hasta ahora cada migración corría en su propia transacción, pero nada probaba la actualización con datos como los de la tienda, no quedaba copia de la base antes de migrar y la guía decía que, si algo salía mal, bastaba con reinstalar la versión anterior. No basta: una caja vieja se niega a abrir una base que ya está en un esquema más nuevo (`SchemaNewerThanAppError`), a propósito, para no dañarla.

## Decisiones

### Prueba permanente de actualización desde cada versión de campo
- `upgrade/field-register.ts` construye la base que deja una caja después de semanas de uso, con las mismas sentencias que escribía cada versión: usuarios con PIN, apariencia, diseño del ticket, teclas, impresora, productos por pieza, metro, kilo y litro con varios códigos, existencias iniciales con costo, ajuste y merma, un cambio de precio, un producto dado de baja, dos proveedores con códigos, mínimos, pedidos y listas de precios, faltantes, cuatro días de ventas (efectivo, transferencia, tarjeta, pago mixto), una venta abandonada, una devolución, entradas, retiros, un gasto pagado de la caja, un corte que no cuadra por 5 pesos, una captura atrasada de otro día (E1-60), una caja que se quedó sin corte con una venta esperando su cobro y la cola de sincronización.
- Las versiones de campo son 0.2.11 (esquema 23), 0.2.15 (27) y 0.2.24 (35). Desde 0.2.12 se agrega una cotización y desde 0.2.24 un cliente con venta a crédito y abono.
- `upgrade-from-field.test.ts` migra cada una al último esquema y comprueba: integridad y llaves foráneas; **cada fila de cada tabla vieja, columna por columna**, igual (solo cambian, como deben, los códigos de un producto dado de baja que pasan a su historial); las ventas, base, IVA, devoluciones y neto de cada día; esperado y contado de cada corte; existencia y costo promedio de cada producto; el libro de inventario por tipo; y, además, cifras calculadas a mano. Luego lee la base con el código nuevo: el corte recalculado da el mismo esperado que guardó la versión vieja, cada corte cae en su día, «Resumen» da las mismas ventas por día, la caja sin corte se retoma en su día con su venta pendiente, la búsqueda y los códigos funcionan y los ajustes del dueño se conservan.
- Las versiones viejas se reconstruyen con `MIGRATIONS.slice(0, n)`. Eso solo es fiel si una migración publicada nunca cambia, así que `shipped-migrations.test.ts` guarda la huella SHA-256 de las 36 migraciones publicadas y falla si alguien edita una. Se verificó además que las migraciones 1 a 23 del código actual son idénticas byte por byte a las de la etiqueta de 0.2.11.

### Copia de la base antes de migrar
- `LocalStore.open`, cuando la base existe y le faltan migraciones, primero escribe una copia consistente a su lado con `VACUUM INTO` (incluye lo que esté en el WAL): `pos.before-update-<fecha>-schema<n>-app<versión>.db`. Se guardan las tres más recientes.
- Si la copia no se puede escribir (disco lleno, permisos), la caja **no migra** y muestra el error de arranque que ya existía: es preferible no abrir a actualizar sin red de seguridad.
- Una base nueva o ya al día no se copia.

### Reversión
- Cada migración ya corre en su propia transacción junto con su número de versión; una que falla se deshace completa y la base queda en la versión anterior (probado con una migración que falla a la mitad).
- Si la actualización termina bien pero algo se ve mal, regresar es: instalar la versión anterior **y** reemplazar `pos.db` por la copia `pos.before-update-…`. Las ventas hechas con la versión nueva no están en esa copia. Está explicado en `docs/actualizar-la-caja.md`.

### Ajustes que una actualización no debe reiniciar
- El teclado guardado por una versión vieja no conoce las acciones nuevas. Antes, si la tecla de fábrica de una acción nueva (Mayús+F5 Clientes, Mayús+F6 Apartados, Mayús+F7 Por cobrar, Mayús+F8 Club, Mayús+F12 Cotizaciones) ya la usaba el dueño para otra cosa, **todo el teclado volvía a los valores de fábrica**. Ahora (`keymapFromSaved`) las teclas del dueño ganan y la acción nueva toma su tecla de fábrica o, si está ocupada, la primera libre de Ctrl+F1…F12, Alt+F1…F12, Ctrl+Mayús+F… y Alt+Mayús+F…. Solo un teclado roto por sí mismo (dos acciones en una tecla) vuelve a fábrica.
- El diseño del ticket y el corte ya se mezclaban con los valores de fábrica de los campos nuevos; la prueba lo confirma.

## Alternativas descartadas
- **Guardar bases binarias de cada versión en el repositorio.** Congelan los bytes, pero pesan, no se pueden revisar en un PR y envejecen. La huella de las migraciones da la misma garantía con un generador legible.
- **Copiar el archivo `pos.db` a mano antes de migrar.** Lo reciente puede seguir en el WAL y la copia saldría incompleta; `VACUUM INTO` lee una sola foto consistente.
- **Migraciones de bajada.** Duplican cada cambio y casi nunca se prueban; la copia previa es más simple y segura.

## Consecuencias
- Cada versión nueva corre la prueba de actualización desde 0.2.11, 0.2.15 y 0.2.24; una migración que descuadre una cifra vieja rompe el CI.
- Al publicar un instalador hay que agregar la huella de sus migraciones nuevas a `shipped-migrations.test.ts`, y su esquema a `FIELD_RELEASES` cuando llegue a la tienda.
- La carpeta de datos guarda hasta tres copias previas a una actualización (cada una del tamaño de la base).
