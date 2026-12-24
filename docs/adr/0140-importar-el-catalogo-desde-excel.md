# ADR 0140: Importar el catálogo desde un libro de Excel (.xlsx)

Estado: Aceptada · Fecha: 2026-12-24 · Concreta F4-12 (RF-005). Se apoya en los ADR 0011 (dinero en enteros), 0042 (matriz de permisos), 0062 (importación por CSV y su reporte por fila) y 0064 (pantallas del catálogo en el panel).

## Contexto
Un negocio nuevo del SaaS no siempre viene de Eleventa: trae su catálogo en un libro de Excel, a veces con varias hojas y con títulos que no son los nuestros. La importación por CSV (F0-18, ADR 0062) ya valida y guarda fila por fila con un reporte de las que fallan; falta leer `.xlsx` sin abrir un hueco de seguridad.

Un `.xlsx` es un ZIP con XML adentro. Eso trae riesgos que un CSV no tiene:
- **Bomba ZIP:** unos KB que se expanden a GB y tumban el servidor.
- **XML con DTD** (entidades que se expanden sin fin o que leen archivos del servidor, XXE).
- **Macros** (`.xlsm` renombrado a `.xlsx`) y **vínculos a otros libros**: nunca se ejecutan aquí, pero un libro que los trae no es una lista de precios normal.
- **Fórmulas:** evaluarlas sería ejecutar lógica del archivo.
- **Números en coma flotante:** Excel guarda `19.99` calculado como `19.989999999999998`, y un código de barras escrito como número pierde sus ceros a la izquierda.

## Opciones
**Lector**
1. **Apache POI.** El más completo, pero pesado (≈15 MB con sus dependencias), con un historial largo de CVE y un modo de *streaming* (SAX) incómodo.
2. **`fastexcel-reader` 0.20.4 (org.dhatim, Apache 2.0).** Solo lee, por *streaming* con StAX (Aalto), devuelve los números como `BigDecimal` desde el texto del archivo, no evalúa fórmulas y viene con el DTD y las entidades externas apagados. Dependencias: `aalto-xml` 1.4.0 y `commons-compress` 1.28.0, sin CVE conocidas (las de `commons-compress` se corrigieron en 1.26). Mantenido: última versión de diciembre de 2026.
3. **Lector propio** con `java.util.zip` y StAX. Control total, pero son cientos de líneas de formato OOXML que mantener (cadenas compartidas, estilos, fechas de 1904).

**Dónde se lee el libro**
1. **En el navegador** (SheetJS) y se manda un CSV al núcleo: el núcleo queda igual, pero las reglas de dinero y de códigos se repartirían entre dos lenguajes y la versión libre de SheetJS dejó npm.
2. **En el núcleo**, con el mismo flujo de revisión y carga del CSV.

**Cómo se eligen las columnas**
1. Solo por título, como el CSV.
2. **El dueño elige la hoja y la columna de cada dato** viendo las primeras filas, con la sugerencia por título ya puesta.

## Decisión
Lector 2, núcleo 2 y columnas 2.

### Núcleo (módulo `catalog`)
- **`CatalogWorkbook`** lee el libro. Antes de que lo vea la librería, **descomprime cada parte una vez contando bytes** con el mismo `ZipFile` de `commons-compress` sobre la misma copia en memoria que usa `fastexcel` (si las dos lecturas vieran ZIP distintos, un archivo manipulado podría esconder algo). Rechaza con un mensaje en español:
  - archivo vacío, de más de **5 MB**, firma de `.xls` antiguo o protegido con contraseña (OLE2), o que no sea ZIP;
  - más de **2,000 partes**, más de **64 MB** descomprimidos en total, o una parte de más de 1 MB que crezca más de **100 veces** (el mismo umbral que POI);
  - `vbaProject.bin`, `xl/macrosheets/`, `xl/dialogsheets/`, `xl/activeX/` o el tipo `macroEnabled` en `[Content_Types].xml` (macros);
  - `xl/externalLinks/` (vínculos a otros libros);
  - cualquier XML con `<!DOCTYPE` o `<!ENTITY`, o en UTF-16.
- **Fórmulas:** se toma el valor que Excel guardó la última vez que calculó; nunca se evalúan. Una fórmula sin valor guardado queda vacía y la fila falla con su motivo.
- **Números sin `double`:** el texto del número pasa a `BigDecimal` y se redondea a las **15 cifras significativas** que guarda Excel (`19.989999999999998` → `19.99`). Un precio con más de 4 decimales de verdad (`19.98765`) sigue fallando como en el CSV; nunca se redondea un precio en silencio. El porcentaje (`0.16` con formato `0%`) se lee como `16`. Las fechas se leen como `yyyy-mm-dd` (sistema 1900 o 1904).
- **Códigos como texto:** un código escrito como texto conserva sus ceros; uno guardado como número con formato de ceros (`0000000`) los recupera; un número de 13 cifras nunca sale en notación científica.
- **Límites de filas y columnas:** 20,000 filas con datos (el mismo tope del CSV, que se comprueba leyendo una fila de más) y 60 columnas por fila. Las filas en blanco se saltan pero el reporte usa el **número de fila de Excel**.
- **`CatalogImport`** recibe filas de texto con su número de línea: el CSV y la hoja pasan por la misma validación, el mismo `ProductCatalog.create` por fila, la misma llave de idempotencia por código, la misma bitácora y el mismo reporte. Las columnas elegidas se revisan: campo conocido, columna con título y ninguna repetida.
- **Endpoints** (permiso `catalog.import`, dueño y encargado):
  - `POST /imports/catalog/workbook/sheets`: cuerpo `.xlsx` (o `application/octet-stream`); devuelve las hojas en el orden de sus pestañas, si están ocultas, sus primeras 6 filas y las columnas que sugieren sus títulos. No guarda nada.
  - `POST /imports/catalog/workbook?sheet=…&code=…&name=…&price=…[&unit&tax&satProductKey&satUnitKey][&dryRun][&report=csv]`: la misma respuesta que `POST /imports/catalog`. Sin columnas, se buscan por título como en el CSV.
  - El cuerpo se lee hasta 5 MB + 1 byte, así que una subida más grande se rechaza sin guardarla entera.

### Panel (`/catalog/import`)
- El mismo selector acepta `.xlsx` o CSV; se distinguen por su firma (`PK\3\4`), no por el nombre.
- Con un libro aparece **«Hoja y columnas»**: la hoja (la primera visible cuyos títulos nombran código, nombre y precio), las primeras filas con su número de fila y la letra de cada columna, y un selector por dato con la sugerencia puesta. «2. Revisar archivo» se activa cuando código, nombre y precio tienen columna y ninguna se repite.
- Después, el mismo reporte y el mismo «3. Cargar» del CSV. Si el dueño cambia la hoja o una columna después de revisar, la carga se oculta hasta revisar otra vez: nunca se carga algo distinto de lo revisado.
- El archivo viaja en cada paso por la Server Action (sin estado en el servidor); el límite de 10 MB de Next.js ya alcanza.

## Consecuencias
- Un negocio sin Eleventa trae su catálogo desde Excel con el mismo reporte por fila y sin pasar por CSV.
- Se agrega una dependencia de lectura (≈600 KB con las suyas) en vez de POI.
- La primera fila con datos de la hoja son los títulos: un libro con un encabezado decorativo arriba se arregla borrándolo en Excel o eligiendo la hoja buena.
- Los libros de prueba (`services/core/src/test/resources/catalog/xlsx`) se generan con `make_fixtures.py` desde XML legible, sin datos de la tienda, incluidos los maliciosos (bomba de 40 MB en 41 KB, macros, vínculos, DTD y `.xls` antiguo).
- `.xlsx` queda como binario en `.gitattributes`.
