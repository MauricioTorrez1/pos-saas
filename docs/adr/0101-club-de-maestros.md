# ADR 0101: Club de maestros con listas de precios y libro de puntos

Estado: Aceptada · Fecha: 2026-12-10 · Concreta F2-06 (RF-056). Se apoya en los ADR 0011 (dinero en enteros), 0030 (devoluciones aparte de la venta), 0033 (precios sin listas), 0048 (descarga de cambios), 0092 (clientes en la caja) y 0097 (crédito y abonos en un libro de solo agregar).

## Contexto
La tlapalería vende mucho a plomeros, electricistas y albañiles que vuelven cada semana. El dueño quiere darles un precio de mayoreo y premiar que regresen, sin que la caja dependa de internet. El ADR 0033 dejó fuera las listas de precios; F2-04 dejó a los clientes en la caja. Faltaba decir quién es «maestro», con qué precio compra y cómo gana y gasta puntos sin que dos cajas los gasten dos veces ni se pierdan al devolver.

## Decisiones

### Miembros y listas de precios
- Una **lista** es un nombre, un descuento en puntos base sobre el precio público y, si el dueño quiere, precios especiales por producto. Un **miembro** es un cliente con oficio opcional y una lista (o precio público). Solo el dueño los cambia; una cajera usa su PIN (`OwnerGate`), y cada cambio va a la bitácora.
- Las listas y los miembros son **ajustes de cada caja** (tablas locales, sin sincronizar), igual que las cotizaciones. Mientras el negocio tenga una caja basta; repartirlos entre cajas queda para cuando haya más de una.
- El precio de lista se redondea a centavos completos (mitad hacia arriba), **nunca baja del costo con IVA** (redondeado hacia arriba al centavo) y **nunca sube del precio público**. Un producto sin costo conocido sí toma el descuento.
- Al asignar el cliente a la venta, la pantalla pide los precios (`club:prices-for`) y muestra «público $X» junto a cada línea. El proceso principal vuelve a poner el precio de lista al guardar la venta (`PendingSales` con `ListPricer`), así que la pantalla no puede inventar precios.

### Puntos
- **Ganar:** `floor(elegible × pagadoAhora / total / centavosPorPunto)`. *Elegible* es la suma de las líneas cuyo margen sobre el precio sin IVA no baja del mínimo del dueño (5 % de fábrica); «Varios» nunca gana. *Pagado ahora* excluye lo que fue a crédito (`account`) y lo pagado con puntos. Lo de crédito gana al abonarse, por importe (sin filtro de margen, porque el abono no sabe a qué productos paga).
- **Canjear:** método de pago `points` (forma de pago SAT 05, monedero electrónico), en puntos enteros, nunca más que el saldo ni que deje la venta bajo su costo. No cuenta en el corte de caja. La revisión (`ClubBook.checkRedeem`) corre justo antes de la transacción que escribe el canje, sin esperar nada entre las dos, así que una caja no gasta dos veces los mismos puntos. Con varias cajas sin internet el riesgo existe y se acepta: el saldo puede quedar negativo y lo paga el siguiente punto ganado.
- **Devolver:** se recalcula lo que la venta conserva con lo elegible que no regresó (tabla `club_sale_line` recuerda qué líneas ganan) y se quitan solo los puntos de diferencia (`reverse`). Lo reembolsado en puntos regresa en proporción, con el valor por punto guardado en el canje (`restore`).
- **Vencer:** apagado de fábrica. Con N meses, cada lote (`earn` o `restore`) vence a los N meses; los movimientos que restan gastan primero los lotes más viejos (PEPS) y lo que quede de un lote vencido se escribe una vez como `expire` (índice único por lote).

### Libro de solo agregar, en la caja y en el núcleo
- `loyalty_entry` tiene cinco tipos (`earn`, `reverse`, `redeem`, `restore`, `expire`) con su signo y sus ligas validados por `CHECK`; el saldo es la suma de los puntos, nunca se guarda. En la caja, disparadores impiden cambiar o borrar; en el núcleo (Flyway V28) RLS forzado y `REVOKE UPDATE, DELETE, TRUNCATE` a `pos_app`.
- Índices únicos: una venta gana una vez y canjea una vez, un abono gana una vez, un lote vence una vez, aunque lo escriban dos cajas.
- La caja calcula todo; el núcleo solo guarda y reparte. Cada movimiento viaja como `loyalty_entry.recorded` en la misma transacción que la venta, la devolución o el abono (los ganchos corren dentro de esa transacción), y regresa a las demás cajas como entidad `loyalty_entry`. Al recibirlo, la caja usa `ON CONFLICT DO NOTHING`: ignora duplicados, pero un movimiento que rompe una regla falla la página en vez de desaparecer.
- Dentro del mismo instante el orden es el de escritura (`rowid`), no el UUIDv7, que no es creciente dentro del mismo milisegundo.

### Pantallas, ticket y reporte
- «Club de maestros» en el menú Clientes (`Mayús F8`): miembros, listas, reglas de puntos y reporte (miembros, ventas por miembro, puntos sin usar y lo que valen, que es lo que el negocio debe). En «Clientes», «Club de …» inscribe y muestra saldo e historial.
- El ticket de un miembro imprime la lista, lo que ahorró, los puntos ganados y canjeados y el saldo.

## Consecuencias
- Caja 0.2.28 con la migración local 36; núcleo con V28 y el módulo `loyalty`; contrato con `points` y los movimientos del libro.
- Las listas no se reparten entre cajas ni las ve el panel todavía.
- Una cotización sigue usando el precio público; el precio de lista se aplica cuando la cotización se convierte en venta con el cliente asignado.

## Alternativas descartadas
- **Guardar el saldo en el cliente:** dos cajas sin internet se pisarían; un libro se une sin conflictos.
- **Que el núcleo calcule los puntos:** la caja debe dar y canjear puntos sin internet.
- **Descuento en vez de método de pago:** el canje cambiaría el total de la venta y su IVA; como pago, la factura muestra el monedero y el corte lo deja fuera.
- **Revertir todos los puntos en cualquier devolución:** castigaría al cliente por devolver un artículo que no ganaba.
