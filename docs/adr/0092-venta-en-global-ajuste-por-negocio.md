# ADR 0092: Qué hacer con una venta que ya va en una global timbrada es un ajuste de cada negocio; por omisión, solo en la tienda

Estado: Aceptada · Fecha: 2026-12-07 · Concreta F2-02 (RF-057). Usa los ADR 0042, 0080 y 0091.

## Contexto
Un cliente puede pedir la factura de una venta que ya entró en una factura global timbrada. El SAT se la reconoce, pero entonces la global se cancela con motivo 04 («Operación nominativa relacionada en una factura global») y se emite de nuevo sin esa venta. El ADR 0080 ya lo resuelve en el panel: la factura individual se timbra, guarda `overlaps_global_invoice_id` y la global aparece «Por corregir». El portal de autofactura (ADR 0091) mandaba esos casos a la tienda.

El contador todavía no confirma cómo lo quiere la tienda, y cada negocio del SaaS puede tener otro contador. Además, cada venta facturada aparte obliga a rehacer la global, y eso no conviene que lo dispare un cliente desde internet sin que nadie en la tienda se entere.

## Opciones
1. **Regla fija en el código.** Simple, pero cada cambio del contador o de la norma pide un despliegue, y no sirve para varios negocios.
2. **Ajuste por negocio con tres valores** (`refuse`, `store_only`, `allow`), guardado en una tabla con RLS, que solo cambia el dueño y que queda en la bitácora.
3. **Ajuste por negocio y por periodo** (por ejemplo, permitirlo solo en el mes de la global). Más fino, pero nadie lo pidió y complica la prueba.

## Decisión
Opción 2.

- **Tabla `invoicing_setting`** (V23): una fila por negocio con `sale_in_global_policy`, protegida con RLS. Sin fila vale el valor por omisión, así que no hay que sembrar nada al crear un negocio.
- **Los tres valores:**
  - `refuse`: nadie la factura. `POST /invoices` responde 422 `sale_in_global` con el id de la global, y nada viaja a Facturapi.
  - `store_only` (**por omisión**): el panel la factura y marca la global, como en el ADR 0080; el portal manda al cliente a la tienda (estado `IN_GLOBAL`). Es el más seguro porque cada caso lo ve una persona de la tienda, que sabe que debe rehacer la global, y el cliente no pierde su derecho.
  - `allow`: el portal también la factura y marca la global igual.
- **Siempre:**
  - Una global que se está timbrando (`pending`) rechaza la factura con cualquier ajuste: 409 `in_pending_global` en el panel e `IN_GLOBAL` en el portal.
  - Una venta ya facturada sigue con una sola factura viva (409), sin importar el ajuste.
- **Dónde se aplica:**
  - En `IndividualInvoiceService`, dentro de la misma transacción que toma el candado de facturación y reserva la venta. El portal pide el timbrado como canal `PORTAL`, así que si la global se timbra entre la consulta y el timbrado, el núcleo vuelve a decidir con el ajuste.
  - La consulta del portal muestra el estado con la misma regla.
- **Quién lo ve y lo cambia:**
  - `GET /invoices/settings` lo leen quienes facturan (`invoice.issue`).
  - `PUT /invoices/settings` solo lo cambia el dueño, con el permiso nuevo `invoice.settings`.
  - Cada cambio deja `invoicing.settings.changed` en la bitácora con el valor anterior y el nuevo. Guardar el mismo valor no cambia nada.
- **Panel:** la sección «Ajustes de facturación» en `/invoices`. El dueño elige una de las tres opciones; el encargado ve cuál está en vigor.

## Consecuencias
- Si el contador decide otra cosa, el dueño cambia el ajuste sin desplegar.
- `allow` deja que un cliente provoque una global «Por corregir» desde internet. El panel la marca, pero alguien debe cancelarla con motivo 04 y emitirla de nuevo en el plazo que indique el contador.
- `refuse` puede dejar a un cliente sin su factura nominativa, que el SAT le reconoce. Se ofrece porque algunos contadores lo prefieren y lo resuelven por otra vía, pero no es el valor por omisión.

## Por confirmar con el contador
- Cuál de los tres valores usa la tienda.
- Si con `allow` hay un plazo para rehacer la global.
