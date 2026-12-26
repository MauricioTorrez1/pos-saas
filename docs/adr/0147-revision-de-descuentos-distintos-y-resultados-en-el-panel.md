# ADR 0147: Revisión de ventas con descuento distinto y resultados de las sugerencias en el panel

Estado: Aceptada · Fecha: 2026-12-25 · Cierra los pendientes del [ADR 0144](0144-repartidor-de-descuentos-y-promociones-en-caja.md) (F3-14) y del [ADR 0143](0143-medicion-de-resultados-de-las-sugerencias.md) (F5-09). Se apoya en los ADR 0119 (rol `pos_analytics`), 0129 (Data API cerrado), 0133 (API de analítica privada) y 0030 (una venta completada no se edita).

## Contexto
F3-14 marca en `promotion_discrepancy` las ventas cuyo descuento no coincide con las reglas, pero el dueño solo lo veía en la auditoría. F5-09 mide promociones con `sale_line_promotion`, pero el rol de analítica no podía leer esa tabla en el núcleo, así que desde PostgreSQL siempre respondía `no_promotion_data`. Y los resultados de F5-09 no tenían pantalla.

## Opciones
**Cómo guardar «revisada»**
1. Columna `reviewed_at` en `promotion_discrepancy`. Rompe su protección de solo agregar (V44).
2. **Tabla propia de solo agregar `promotion_discrepancy_review`**, una fila por discrepancia, con quién, cuándo y una nota opcional.
3. Solo la entrada de auditoría. Filtrar «por revisar» obligaría a leer la auditoría.

**Qué lee la analítica**
1. `sale_line_promotion`, `promotion_rule_revision` y `promotion_discrepancy`.
2. **Solo `sale_line_promotion`**: es lo único que usa la medición.

## Decisiones
- **Opción 2 en ambos casos.** V46 hace `GRANT SELECT ON sale_line_promotion TO pos_analytics`. Las revisiones de reglas, las discrepancias y su revisión quedan fuera de la analítica; la seguridad por renglón de V44 sigue mostrando un negocio a la vez y los roles del Data API no reciben nada.
- `PostgresSalesSource.promotion_lines` lee igual que la caja (primera regla de cada renglón, mismas devoluciones y días). Un núcleo sin V44 o sin V46 (tabla inexistente o permiso negado) responde `no_promotion_data`, no un error.
- `GET /promotions/discrepancies` (permiso `promotion.manage`, solo del dueño): filtros `from`, `to` (día de negocio: `business_date`, si no el día local del cobro), `registerId` y `state` (`pending` por omisión, `reviewed`, `all`); hasta 100 ventas, la más reciente primero. Cada renglón trae lo que aplicó la caja y lo que dan las reglas, en centavos, con la regla, su nombre y su **revisión**: la que guardó la caja y la vigente en `completedAt`, la misma que usó la revalidación.
- `POST /promotions/discrepancies/{id}/review` con nota opcional (máximo 500): escribe la revisión y la auditoría `promotion.discrepancy.reviewed` en la misma transacción. Repetirlo responde la primera revisión y no audita dos veces. La venta nunca cambia.
- Panel: «Ventas con descuento distinto» en `/promotions/discrepancies`, con filtros por días, caja y estado, y el botón «Marcar como revisada». Las cajas del filtro salen de las ventas marcadas, porque el núcleo no tiene lista de cajas para el panel.
- Panel: pestaña «Resultados» en «Análisis», con las tres mediciones de F5-09 en paralelo: acierto por versión (1 − WAPE) contra repetir la semana pasada y su tendencia; qué pasó con los combos sugeridos hace 28 días (o el día de `?suggested_on=`) con el margen mínimo del dueño; y el aumento y el cambio de margen de cada promoción, nombrada con las reglas del núcleo. Cada parte espera por su cuenta: `no_promotion_data`, sin pronóstico, sin tickets, sin fuente o un servicio anterior a F5-09 (el 404 `Not Found` de FastAPI) se muestran como «Aún no hay resultados», no como alerta.

## Consecuencias
- La revisión se audita al marcarla; leer la lista no deja auditoría, como las demás lecturas del dueño.
- La lista arma cada venta con dos consultas pequeñas (renglones y revisiones); con el tope de 100 basta para una tienda.
- Desplegar el núcleo con V46 antes de esperar promociones medidas desde PostgreSQL; sin V46 la pantalla sigue diciendo que aún no hay datos.
