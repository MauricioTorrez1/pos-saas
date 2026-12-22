# ADR 0128: Un mismo código de barras para las presentaciones de un producto

Estado: Aceptada · Fecha: 2026-12-21 · Concreta E1-85. Cambia una regla del ADR 0106 (presentaciones) y se apoya en el ADR 0109 (kilo o pieza) y en el 0105 (actualizar sin perder datos).

## Contexto
El dueño pidió que en F10 → Productos → «Agregar presentación» una presentación pueda llevar el mismo código de barras que su producto: los clavos se venden por pieza con la etiqueta `0002`, y su presentación por kilo trae la misma etiqueta, o al revés. El ADR 0106 decía que el código de una presentación no podía repetir el de otro producto **ni el de otra presentación**, y la migración 38 lo hacía cumplir con un índice único sobre `(tenant_id, barcode)` de `product_packaging`.

## Opciones
**Hasta dónde se permite repetir un código**
1. **Dentro de un mismo producto: su código y el de cualquiera de sus presentaciones.** Un código sigue siendo de un solo producto, así que el inventario y los reportes no cambian.
2. **Entre productos distintos.** Un escaneo tendría que preguntar de qué producto se trata, y un código de barras dejaría de identificar al producto.

**Qué pasa al escanear un código compartido**
1. **Preguntar cuál, con solo las presentaciones que lo comparten y la unidad base primero.** Enter toma la base; las flechas o los números eligen las otras.
2. **Agregar siempre la base.** La pieza con la misma etiqueta nunca se podría escanear.

**Cómo lo cuida la base de datos**
1. **Quitar el índice único y poner disparadores que solo impiden cruzar productos.** Dicen la regla exacta.
2. **Un índice único sobre `(tenant_id, product_id, barcode)`.** Impediría que dos presentaciones del mismo producto compartan código, y no impide que otro producto lo tome.

## Decisión
- Opción 1 en las tres preguntas.
- **La regla:** un código de barras es de un solo producto. Ese producto puede darlo a la vez a sí mismo y a cualquiera de sus presentaciones. `PackagingService` acepta el código si su dueño es el mismo producto (`codeOwner`), y el panel del producto ya aceptaba agregar al producto un código que tuviera una de sus presentaciones. Un código de otro producto se sigue rechazando con «El código … ya es de «…»».
- **Migración 43** (`share_barcodes_between_packagings_of_one_product`): borra el índice único `product_packaging_barcode`, crea un índice normal para buscar por código y agrega dos disparadores (`BEFORE INSERT` y `BEFORE UPDATE OF barcode, product_id`) que rechazan con «a barcode belongs to one product» un código que ya tenga otro producto en `product_barcode` o en sus presentaciones. No cambia ninguna fila: una caja con presentaciones se actualiza tal cual.
- **El catálogo:** `ProductCatalog.findByCode` devuelve `scannedChoices` cuando un código coincide con dos o más formas de vender el producto: `includesBase` si el producto mismo lo tiene, y los ids de las presentaciones que lo tienen, de la más chica a la más grande. Un código que solo tiene una presentación se sigue agregando directo con `scannedPackagingId` (ADR 0106), y un código del producto que ninguna presentación comparte abre «¿Cómo se vende …?» con todas, como antes.
- **El selector rápido:** con `scannedChoices`, `PackagingPicker` muestra solo esas opciones con el título armado de sus nombres: «¿Kilo o pieza?», «¿Pieza o bolsa de 1 kg?», y el nombre del producto abajo. La base va primero y resaltada, así que Enter la toma; flechas, `1`–`9` o un clic eligen otra. Las teclas en ráfaga del lector se siguen ignorando, y `25*` antes del escaneo sigue aplicando a lo que se elija.

## Consecuencias
- Los clavos que se venden por pieza y por kilo pueden traer una sola etiqueta en el anaquel.
- Las presentaciones siguen siendo un ajuste local de la caja (ADR 0106): el código compartido no viaja al núcleo y la sincronización no cambia.
- La recepción rápida (E1-77) toma un código compartido como el producto en su unidad base, porque recibir es en la unidad del proveedor.
- Un código que llega del núcleo para un producto nunca choca con estos disparadores, porque solo vigilan `product_packaging`.

## Alternativas descartadas
- **Un producto aparte «Clavo por pieza» con su propio código:** dos existencias del mismo clavo (ADR 0109).
- **Distinguir por prefijo en la etiqueta (`0002` y `P0002`):** obliga a reetiquetar y el dueño quiere una sola etiqueta.
