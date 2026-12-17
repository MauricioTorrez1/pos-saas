# ADR 0111: Recepción rápida de pedidos con escáner

Estado: Aceptada · Fecha: 2026-12-16 · Se apoya en los ADR 0090 (recepción contra pedido, F2-13), 0094 (cuentas por pagar, F2-14), 0098 (menú agrupado), 0105 (actualizar sin perder datos) y 0106 (venta por paquete).

## Contexto
El dueño tarda mucho recibiendo un pedido. La pantalla de F2-13 sirve, pero pide abrir el pedido, ir renglón por renglón escribiendo la cantidad y el costo antes de IVA, y no deja recibir algo que no estaba en el pedido ni recibir sin pedido. La factura trae los costos con y sin IVA, y compararlos a mano es lento. Pidió un panel en un menú de arriba donde vaya escaneando o escribiendo códigos con la cantidad, con el costo con y sin IVA editable ahí mismo, o propuestas para resolver la lentitud.

## Decisiones

### Dónde vive
- Menú **Inventario → «Recibir mercancía»**, junto a «Pedido a proveedor», con su propia tecla: **Mayús+F10** (acción `receiveGoods`, configurable en Ajustes como las demás). Una caja que se actualiza la recibe sin tocar las teclas del dueño (`keymapFromSaved`, ADR 0105).
- El panel no duplica la recepción: al terminar usa `PurchaseOrderService` y `PurchaseReceiptService` de F2-13, así los movimientos `purchase`, el costo promedio, la bitácora, la operación `purchase_receipt.recorded` y la cuenta por pagar salen igual que hoy.

### Cómo empieza
- Se elige el proveedor y luego uno de sus pedidos enviados que no han llegado completos, o **«Sin pedido»**.
- Con pedido, el panel arranca con sus renglones en cero: se ve lo pedido, lo que ya llegó antes y lo que va llegando.
- Las recepciones a medias aparecen al abrir el panel para **retomarlas**.

### Escanear
- Cada escaneo o código escrito suma 1 al producto; `12*código` suma 12. Un código de paquete (ADR 0106) suma las piezas del paquete.
- Con la caja de código vacía, `+` y `−` cambian en 1 el renglón seleccionado (el último escaneado). La cantidad también se escribe directo.
- Se reconocen, en este orden: código de barras del producto o de un paquete, código del proveedor (los que vienen de sus listas de precios, E1-51 y E1-66) y, si no, el nombre (se elige de una lista).
- Un pitido corto confirma y el renglón se marca y sube a la vista. Un código desconocido da un tono grave y ofrece **ligarlo** a un producto existente (queda como código de ese proveedor) o **crear el producto** con el formulario de siempre.

### Cada renglón
- Pedido, ya llegó, llega ahora.
- **«Costo s/IVA»** y **«Costo c/IVA»** editables: al escribir uno, el otro se calcula con la tasa de IVA del producto (`costWithTaxE6` y `costWithoutTaxE6`, enteros en millonésimas). Se guarda el costo sin IVA, que es el que usa el libro.
- El costo inicial es el del producto en F10; si no tiene, el de la lista del proveedor y, si no, el del pedido (cambiado en E1-81, ver abajo).
- El **costo anterior** del producto y la diferencia en porcentaje, marcada cuando sube o baja.
- Abajo: subtotal sin IVA, IVA y total con IVA de lo recibido, y dos casillas para lo que dice la factura (subtotal y total). Cada una muestra «Coincide» o la diferencia en pesos.

### Borrador
- El panel guarda solo en la tabla nueva `receiving_draft` (migración local 42) medio segundo después de cada cambio, y al salir con Esc. Un borrador es trabajo en curso, no un registro del negocio: se borra al terminar o al descartarlo, y no viaja al núcleo. Lo que queda para siempre es la recepción.
- La migración solo crea una tabla; no toca filas existentes. La prueba de actualización desde las versiones de campo (ADR 0105) la cubre.

### Terminar (F2)
- Lo que llegó de productos del pedido se registra como una recepción contra ese pedido. Si un producto está en dos renglones del pedido, se reparte llenando lo pendiente en orden y el sobrante va al último.
- Lo que no estaba en el pedido, o todo cuando es «Sin pedido», se registra en un **pedido nuevo creado al recibir** («Agregado al recibir PED-0007» o «Recibido sin pedido»), que se marca como enviado y se recibe en el acto. Así la recepción, el núcleo y las cuentas por pagar siguen sin aceptar renglones sueltos, que sería cambiar el esquema y el contrato.
- Son llamadas separadas (cada servicio abre su transacción), así que el borrador guarda su avance (`createdOrderId`, `mainReceiptId`, `extraReceiptId`) después de cada paso. Si algo falla a la mitad (un PIN equivocado, la luz), volver a terminar continúa donde se quedó y no recibe dos veces.
- El folio de la factura va en las dos recepciones. El subtotal de la factura solo se manda cuando hay una sola recepción, porque cubre toda la factura; con dos, la comparación se ve en el panel.
- El dueño termina sin PIN; un cajero necesita el PIN del dueño, igual que en F2-13.

### Ideas de velocidad implementadas
- **«Recibir todo lo pedido»** (F4): llena cada renglón con lo pendiente al costo del pedido; luego solo se corrigen las diferencias.
- **Importar la factura XML (CFDI 4.0)** (F6): lee los conceptos (`NoIdentificacion`, `Cantidad`, `ValorUnitario`, `Descuento`), el folio y los totales; busca cada concepto por código del proveedor o de barras, llena cantidad y costo sin IVA neto de descuento, y pone el folio, el subtotal y el total de la factura. Los conceptos que no se encuentran quedan en una lista para ligarlos. Se lee con el `DOMParser` del navegador, sin dependencia nueva ni acceso a disco desde el proceso principal.

## Ajustes tras la prueba del dueño (E1-81, 2026-12-17)

**El costo s/IVA mostraba el costo c/IVA.** El dueño lo dijo así: «el costo s/IVA que se muestra en el menu de recepcion de pedido es el costo c/IVA del menu de producto F10». Todos los costos que la caja calcula se guardan sin IVA (F10 en `unit_cost_e6`, ADR 0110; las listas importadas ya le quitan el IVA, ADR 0068), pero la casilla «Costo estimado» del pedido nunca dijo si llevaba IVA, y el dueño, que lee todos los costos con IVA, lo tecleó así. El panel tomaba ese costo como inicial y lo ponía en «Costo s/IVA». Ahora:
- El costo inicial de cada renglón es el de F10 (base segura, sin IVA); si no tiene, la lista del proveedor y, al último, el del pedido.
- Si el costo del pedido es exactamente el costo de F10 con su IVA (a la millonésima o al centavo, como F10 lo muestra), se lee como ese costo con IVA y «Pedido a» muestra el de F10 sin IVA (`orderCostWithoutVatE6`). Un costo de pedido distinto se deja como está: la caja no adivina.
- El encabezado del pedido ahora dice «Costo estimado s/IVA», para que no se vuelva a teclear con IVA.
- «Costo anterior s/IVA» y su porcentaje comparan sin IVA contra sin IVA, igual que antes; el encabezado lo dice.

**Existencia y precio en cada renglón.** El renglón muestra la existencia de ahora (y en cuánto quedará con lo que llega) y el precio de venta con IVA. El precio se cambia ahí mismo con Enter o al salir de la casilla, por el mismo cambio de precio de F10 (`catalog:change-price`): misma bitácora, mismo historial de precios (E1-39, E1-40) y misma sincronización. Una cajera necesita el PIN del dueño, el de la casilla «PIN del dueño» del panel. La existencia no se edita aquí: lo que llega ya la sube al terminar, y un ajuste sigue en su lugar de siempre (conteo cíclico, solo el dueño). El borrador no guarda existencia ni precio: se leen de nuevo al abrirlo, porque cambian mientras espera.

**Subtotal y total de la factura se calculan uno del otro.** Escribir el total con IVA escribe el subtotal sin IVA y al revés. Como los renglones pueden tener tasas distintas (16 %, 0 %, exento), la proporción es la de lo recibido con costo (total ÷ subtotal de los renglones); sin renglones con costo se usa el 16 % general. Enteros, redondeo a medio centavo hacia arriba (`otherInvoiceAmountCents`). Lo que se tecleó a mano no se sobrescribe: el otro valor solo se recalcula cuando se edita su compañero, no al escanear.

No hizo falta migración.

## Ideas que quedan anotadas
- Leer la factura en PDF o en foto con IA (extraer conceptos) para proveedores que no dan XML.
- Convertir la unidad de compra («Caja con 12») en piezas al escanear el código del proveedor; hoy la cantidad y el costo del código son por unidad del producto.
- Imprimir etiquetas de precio de lo recibido al terminar (F0-22 ya imprime etiquetas).
- Que el pedido nuevo creado al recibir se una a la misma cuenta por pagar que la recepción del pedido original, para que una factura sea un solo cargo.
- Recibir desde el celular como lector (cámara) conectado a la caja.

## Alternativas descartadas
- **Permitir renglones sin pedido en `purchase_receipt`.** Cambia una tabla inmutable y el contrato `purchase_receipt.recorded` que ya consume el núcleo; el pedido creado al recibir da lo mismo sin cambiar el contrato.
- **Guardar el borrador en `localStorage` del navegador.** No sobrevive a una reinstalación ni entra en la copia de la base antes de migrar (ADR 0105).
- **Una sola transacción para todo al terminar.** `LocalStore.transaction` no se anida y cada servicio abre la suya; reescribir F2-13 para exponer variantes sin transacción costaba más que guardar el avance.
