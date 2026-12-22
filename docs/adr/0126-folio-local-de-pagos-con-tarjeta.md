# ADR 0126: Folio local de los pagos con tarjeta

Estado: Aceptada · Fecha: 2026-12-21 · Concreta E1-83. Amplía el ADR 0028 (tarjeta tecleada en la terminal) y el ADR 0027 (ticket y folio corto).

## Contexto
El dueño pidió que la caja «vaya creando folios para identificación local» cuando se paga con tarjeta, con la nomenclatura del negocio: «Tlapalería» → `TLAP` y un número. Hoy un pago con tarjeta (`card_manual`) guarda solo el folio que imprime la terminal bancaria, que lo teclea la cajera y que cada banco escribe distinto. Sin un número propio, cuadrar los vouchers contra las ventas obliga a buscar por importe y hora.

El folio debe salir sin internet, como toda venta (la caja vende sin red en cualquier fase), y dos cajas del mismo negocio nunca deben dar el mismo. La regla de siempre sigue: los datos de la tarjeta nunca entran al sistema, y la caja rechaza en las referencias 13 dígitos o más seguidos porque podrían ser un número de tarjeta (ADR 0028).

## Opciones
**De dónde sale que no se repita**
1. **Pedirlo al núcleo.** Único por construcción, pero sin internet no hay folio, y la tarjeta es justo cuando más se necesita la terminal sin esperar.
2. **Un UUID o la hora.** Único sin red, pero no se puede dictar ni teclear en la terminal.
3. **Prefijo del negocio + código de la caja + contador de la caja.** Cada caja cuenta lo suyo, sin red, y la parte de la caja lo hace único entre cajas.

**Cuántos caracteres**
1. **Libre.** Los nombres largos hacen folios que no caben en la referencia de la terminal ni en una línea del ticket.
2. **Fijo de 13: `PPPP` + `RR` + `NNNNNNN`.** Cabe en cualquier campo de referencia, se ordena como texto y alcanza para 9,999,999 pagos con tarjeta por caja.

**De dónde sale el prefijo**
1. **Del nombre del negocio cada vez.** Si el dueño corrige el nombre en Apariencia, los folios cambian de prefijo sin que nadie lo decida.
2. **Del nombre la primera vez, guardado y editable.** Se guarda en `register_setting` y solo el dueño lo cambia, en Ajustes.

## Decisión
- Opción 3, opción 2 y opción 2.
- **Formato:** 13 caracteres, `PPPP` `RR` `NNNNNNN`. Ejemplo en la tienda: **`TLAPC10000001`** = `TLAP` (negocio) + `C1` (caja) + `0000001` (primer pago con tarjeta de esa caja).
  - `PPPP`: las primeras cuatro letras o dígitos del nombre del negocio, en mayúsculas, sin acentos ni espacios («Tlapalería» → `TLAP`, «Él y Yo» → `ELYY`); un nombre corto se completa con `X` (`ABC` → `ABCX`). Debe llevar **al menos una letra**: así el folio nunca tiene 13 dígitos seguidos y nunca parece un número de tarjeta. Sin nombre, o con un nombre de puros dígitos, el prefijo es `CAJA`.
  - `RR`: los dos últimos caracteres del código de la caja que dio el núcleo (E1-82), rellenados con `0` a la izquierda (`C1` → `C1`, `CAJA2` → `A2`, `7` → `07`). Antes de conectar la caja es el provisional `T1`, el mismo del folio corto de la venta.
  - `NNNNNNN`: el contador de la caja, el mayor que ya dio más uno, leído dentro de la transacción que guarda el pago. Cambiar el prefijo o conectar la caja **no lo reinicia**, así que un folio nunca se repite en la caja.
- **Restricción documentada:** las cajas de un mismo negocio deben tener códigos que difieran en sus dos últimos caracteres (`C1`, `C2`… cumplen). El comando de alta del núcleo da `C1` a la primera.
- **Cuándo sale:** cada pago `card_manual` recibe el suyo al completarse la venta (`CardFolioBook`, `local-store/card-folio-book.ts`); un pago mixto con dos tarjetas recibe dos. Efectivo, transferencia, crédito y puntos no llevan folio local. El folio de la terminal (`reference`) sigue siendo obligatorio y no cambia.
- **Antes de cobrar**, al elegir tarjeta la pantalla muestra «Folio local `TLAPC10000001`: tecléalo en la terminal como referencia», para que el voucher y el ticket compartan el número. Es una sugerencia: si la terminal no tiene campo de referencia, el folio igual sale en el ticket.
- **Dónde queda:**
  - SQLite, migración local **44**: `payment.local_folio TEXT`, con `CHECK` (solo en `card_manual`, 13 caracteres, 6 letras o dígitos y 7 dígitos) y un índice único por negocio. Las filas de antes quedan con `NULL`.
  - Ticket: una línea `  Folio local TLAPC10000001` bajo el pago con tarjeta, también en la reimpresión.
  - Pantalla al terminar la venta y en «¿Imprimir ticket?»: «Folio de tarjeta TLAPC10000001».
  - Núcleo, migración **V35**: `sale_payment.local_folio text` con el mismo patrón. El contrato `sync-push-request` acepta `localFolio` **opcional** en el pago, así que una caja vieja que no lo manda sigue entrando.
- **Ajustes (`Shift+F9`) → «Folio de tarjeta»** muestra el prefijo y el siguiente folio; solo el dueño lo cambia (cuatro letras o dígitos con al menos una letra). El cambio queda en la bitácora como `settings.card_folio_prefix` con `ANTES -> DESPUÉS`.

## Consecuencias
- Cuadrar los vouchers del día es buscar el folio local, sin depender del formato de cada banco.
- **Orden de despliegue:** el núcleo con V35 y el contrato nuevo debe estar en producción **antes** de instalar la caja que manda `localFolio`: el núcleo viejo rechaza propiedades que no conoce (`additionalProperties: false`). Mientras tanto, las ventas con tarjeta se quedan en la cola de la caja y suben solas al actualizar el núcleo; nada se pierde.
- Un folio de 13 caracteres cabe en el renglón del ticket de 32 columnas con su sangría.
- Si un día hay dos cajas con el mismo final de código, sus folios podrían repetirse; el índice único del núcleo no lo detecta porque cada caja guarda lo suyo. Por eso la restricción de códigos queda escrita aquí y en el README.

## Alternativas descartadas
- **Usar el folio corto de la venta (`T1-000123`) como folio de la tarjeta:** una venta puede tener dos tarjetas, y el dueño pidió el prefijo del negocio.
- **Guardar los últimos 4 dígitos de la tarjeta para identificarla:** es un dato de la tarjeta y nunca entra al sistema.
