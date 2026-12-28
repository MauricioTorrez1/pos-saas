# ADR 0167: Reparaciones en el panel y borrado de sus fotos con los datos del cliente

Estado: Aceptada · Fecha: 2026-12-28 · Sigue a F2-18. Se apoya en los ADR 0005 y 0036 (outbox), 0035 (RLS), 0042 (tabla de permisos), 0052 (reintento del outbox), 0092 (clientes y su borrado), 0132 (órdenes de reparación) y 0164 (fotos de recepción).

## Contexto
F2-18 dejó las fotos de recepción en un bucket privado y un endpoint con enlaces firmados de 5 minutos, pero el panel no tenía ninguna pantalla de reparaciones. Además, cuando un cliente pide borrar sus datos (`POST /customers/{id}/erase`, o la caja por la sincronización), el núcleo borraba su nombre, teléfono y datos fiscales, pero **las fotos de sus equipos seguían en el bucket**. Una foto de pertenencias es dato personal: debe irse con lo demás.

`repair_photo` es de solo agregar (trigger `reject_modification` y sin `UPDATE`/`DELETE` para `pos_app`). Eso no se toca: es la prueba de qué se recibió.

## Opciones
**Cómo marcar el borrado**
1. Una columna `erased_at` en `repair_photo` con un trigger que solo permita ese cambio. Abre un hueco en la regla de solo agregar y cada lector debe acordarse de filtrar.
2. **Una tabla nueva de solo agregar, `repair_photo_erasure`, con una fila por orden** (V65). Su existencia significa «las fotos de esta orden se borraron». Nada se edita y la marca vale para la orden completa, también para una foto que llegue después.
3. Una fila por foto. No cubre la foto que la caja todavía no subió.

**Cómo llega el aviso a reparaciones**
1. Que el módulo de clientes llame directo a reparaciones. Junta dos módulos y deja el borrado del bucket dentro de la transacción del cliente: si el almacén falla, el cliente no se podría borrar.
2. **Un evento `CustomerErased` en el outbox** (Spring Modulith, ADR 0036), publicado en la misma transacción del borrado, en los dos caminos (panel y caja). Reparaciones lo consume después del commit, en su hilo, y si el almacén falla el evento queda pendiente y el programador del outbox lo vuelve a ofrecer (ADR 0052).

**Qué pantallas necesita el panel**
1. Mostrar las fotos dentro de la ficha del cliente. Deja fuera las órdenes sin cliente registrado.
2. **Lista y detalle de órdenes** (`GET /repairs`, `GET /repairs/{id}`) con un permiso nuevo `repair.read` (dueño y encargado), y en el detalle la galería solo si el núcleo deja ver las fotos (`repair.photo.view`).

## Decisión
- **Evento.** `CustomerErased(eventId, tenantId, customerId, erasedBy)` se publica en la transacción del borrado. Solo lleva ids.
- **Marca (V65).** `repair_photo_erasure (tenant_id, order_id, customer_id, event_id, erased_by, photo_count, erased_at)`, llave `(tenant_id, order_id)`, RLS forzada, trigger de solo agregar y sin `UPDATE`/`DELETE` para `pos_app`. Índice parcial `repair_order (tenant_id, customer_id)`.
- **Consumidor.** `RepairPhotoErasureListener` (`@Async` + `@TransactionalEventListener`) entra al negocio del evento. `RepairPhotoEraser`, en una transacción: por cada orden del cliente toma el mismo *advisory lock* que una subida, inserta la marca con `ON CONFLICT DO NOTHING` y, solo si la insertó, escribe en la bitácora `repair.photos.erased` con el número de fotos. Después, fuera de la transacción, pide al bucket borrar todos los archivos de esas órdenes en **una** llamada (`DELETE /storage/v1/object/{bucket}` con `prefixes`). Un archivo que ya no está no es error, así que repetir es seguro.
- **Reintento.** Si el almacén no responde, la excepción deja el evento en el outbox; el reintento encuentra la marca (no duplica fila ni bitácora) y vuelve a pedir el borrado.
- **Efecto inmediato.** Con la marca, `GET /repairs/{orden}/photos` responde `photos: []` y `erasedAt`, aunque los archivos todavía esperen a salir del bucket; una subida tardía de la caja recibe `409 photos_erased`, que la caja ya trata como definitivo.
- **Panel.** `/repairs` (dueño y encargado) busca por folio, nombre o teléfono; `/repairs/{id}` muestra lo recibido, el estado y la galería. Una orden marcada muestra «Cliente borrado», sin teléfono, y no se encuentra por su nombre ni su teléfono. La galería guarda los enlaces solo en memoria, pide nuevos 30 segundos antes de que venzan (nunca más seguido que cada 5 segundos) y cuando una imagen falla, y usa `referrerPolicy="no-referrer"`. Un 403 de las fotos oculta la sección; los demás errores se explican en español con «Reintentar».

## Consecuencias
- El borrado del cliente no espera al almacén y nunca falla por él; las fotos desaparecen para los lectores en cuanto corre el consumidor (normalmente en menos de un segundo) y del bucket en cuanto el almacén responde.
- Los metadatos de `repair_photo` (llave, tamaño, SHA-256) se quedan: no son datos personales y prueban qué hubo.
- **Pendiente:** `repair_order` guarda todavía el nombre y el teléfono que la caja escribió al recibir el equipo. El panel ya no los muestra, pero siguen en la tabla y la página pública los usa para buscar. Borrarlos de verdad necesita su propia decisión (columna protegida o tabla aparte) y queda como seguimiento. Tampoco se borran las copias de las fotos que la caja aún tenga en su carpeta local.
- Las órdenes sin cliente registrado (`customer_id` vacío) no se tocan: no hay a quién ligarlas.
