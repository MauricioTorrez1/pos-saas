# Decisiones de arquitectura (ADR)

Un ADR (Architecture Decision Record, registro de decisión de arquitectura) explica por qué se tomó una decisión. Ninguna decisión cambia sin un ADR nuevo que reemplace al anterior.

| ADR | Decisión | Estado |
| --- | --- | --- |
| [0001](0001-monolito-modular.md) | Monolito modular con Spring Modulith | Aceptada |
| [0002](0002-caja-electron.md) | Caja en Electron, pantalla separada del hardware | Aceptada |
| [0003](0003-libro-de-movimientos.md) | Inventario como libro de movimientos | Aceptada |
| [0004](0004-rls-multi-tenant.md) | Una base de datos con Row-Level Security | Aceptada |
| [0005](0005-outbox-y-kafka.md) | Outbox y Redpanda desde el inicio | Aceptada |
| [0006](0006-keycloak-y-pin-local.md) | Keycloak en la nube y PIN local en la caja | Aceptada |
| [0007](0007-promociones-json-logic.md) | Promociones con JSON Logic y acciones tipadas | Aceptada |
| [0008](0008-spring-boot-4.md) | Spring Boot 4.1 en lugar de 3 | Aceptada |
| [0009](0009-logica-local-typescript.md) | Lógica local en TypeScript con casos compartidos | Aceptada |
| [0010](0010-guardar-antes-de-cobrar.md) | Guardar la venta antes de cobrar | Aceptada |
| [0011](0011-precision-monetaria.md) | Centavos en totales y mayor escala en unitarios | Aceptada |
| [0012](0012-entregas-y-factura.md) | Factura en la Entrega 1 y terminal integrada en la 2 | Aceptada; la Entrega 2 la cancela el [0085](0085-cancelar-la-entrega-2.md) |
| [0013](0013-stack-completo.md) | Stack completo desde el inicio | Aceptada, precio por confirmar |
| [0014](0014-maven-uv-junit.md) | Maven, uv y JUnit 6 | Aceptada |
| [0015](0015-escaneo-de-seguridad.md) | Gitleaks, OSV-Scanner y Dependabot | Aceptada |
| [0016](0016-keycloak-en-postgresql.md) | Keycloak con base propia y stack local probado en cada PR | Aceptada |
| [0017](0017-n8n-y-dbt-locales.md) | n8n con SQLite y dbt v2 OSS bajo pedido | Aceptada |
| [0018](0018-escaneo-de-java-con-sbom.md) | Escaneo de Java con la lista real de Maven | Aceptada |
| [0019](0019-caja-primero.md) | Empezar por la caja y conectar el servidor después | Aceptada |
| [0020](0020-casos-compartidos.md) | Casos en JSON y cálculo de Java fuera de los módulos | Aceptada |
| [0021](0021-sqlite-de-la-caja.md) | SQLite de la caja con `node:sqlite` | Aceptada |
| [0022](0022-libreria-de-dinero.md) | Librería de dinero como código fuente, piezas enteras y lectura estricta de texto | Aceptada |
| [0023](0023-iva-incluido-por-linea.md) | IVA incluido, con la base redondeada por línea y el IVA por diferencia | Aceptada |
| [0024](0024-pantalla-de-venta.md) | Pantalla de venta con búsqueda FTS5 y apariencia acotada | Aceptada |
| [0025](0025-maquina-de-estados-de-la-venta.md) | Máquina de estados de la venta, con reglas también en la base | Aceptada |
| [0026](0026-cobro-con-efectivo-transferencia-y-mixto.md) | Cobro con efectivo, transferencia y pago mixto | Aceptada |
| [0027](0027-ticket-escpos-y-folio-corto.md) | Ticket ESC/POS, folio corto y reimpresión | Aceptada |
| [0028](0028-tarjeta-tecleada-cajon-y-cantidades-medidas.md) | Tarjeta tecleada, cajón por la impresora y cantidades medidas | Aceptada |
| [0029](0029-acceso-con-pin-y-sesion-de-caja.md) | Acceso con PIN, sesión de caja y corte con arqueo | Aceptada |
| [0030](0030-devoluciones-como-registro-compensatorio.md) | Devoluciones como registro compensatorio | Aceptada |
| [0031](0031-inventario-importacion-respaldo-e-instalador.md) | Inventario por movimientos, carga desde Eleventa, respaldo cifrado e instalador | Aceptada |
| [0032](0032-ajustes-kardex-bitacora-y-reporte-del-dia.md) | Ajustes, mermas, kardex, bitácora y reporte del día | Aceptada |
| [0033](0033-articulo-varios-con-precio-libre.md) | Artículo varios con precio libre | Aceptada |
| [0034](0034-flyway-y-modelo-base.md) | Flyway, UUIDv7 generado por el núcleo y modelo base | Aceptada |
| [0035](0035-rls-rol-de-aplicacion-y-tenant-por-transaccion.md) | RLS, rol de aplicación y `tenant_id` fijado en cada transacción | Aceptada |
| [0036](0036-outbox-con-modulith-y-redpanda.md) | Outbox con Spring Modulith, tabla por Flyway y eventos con contrato | Aceptada |
| [0037](0037-observabilidad-del-nucleo.md) | Observabilidad del núcleo con OpenTelemetry, `tenant_id` y Sentry | Aceptada |
| [0038](0038-bitacora-de-auditoria-solo-agregar.md) | Bitácora de auditoría de solo agregar | Aceptada |
| [0039](0039-keycloak-oidc-y-tenant-en-el-token.md) | Keycloak con OIDC, `tenant_id` en el token y tenant fijado por petición | Aceptada |
| [0040](0040-envio-desde-la-caja-con-outbox.md) | Envío desde la caja con outbox local, lotes en orden y reintentos con retroceso | Aceptada |
| [0041](0041-cliente-de-facturapi.md) | Cliente de Facturapi detrás de una interfaz, con reintentos solo en lecturas | Aceptada |
| [0042](0042-roles-y-permisos-por-endpoint.md) | Roles y permisos por endpoint, con rol leído de la base | Aceptada |
| [0044](0044-panel-next-con-login-oidc.md) | Panel Next.js con login OIDC del lado del servidor y sesión en cookie cifrada | Aceptada |
| [0043](0043-registro-de-caja-y-pin-en-el-servidor.md) | Registro de caja con código de un solo uso y PIN con Argon2id en el servidor | Aceptada |
| [0046](0046-recepcion-idempotente-en-el-nucleo.md) | Recepción idempotente de lotes en el núcleo, una transacción por operación | Aceptada |
| [0047](0047-editar-precio-de-un-producto-en-la-caja.md) | Editar el precio de un producto en la caja, con PIN del dueño, bitácora y outbox en una transacción | Aceptada |
| [0050](0050-factura-individual.md) | Factura individual con un intento registrado antes de timbrar y consulta antes de repetir | Aceptada |
| [0052](0052-reporte-del-corte-por-correo.md) | Reporte del corte por correo, asíncrono desde el outbox y sin duplicados | Aceptada |
| [0053](0053-recepcion-de-cambios-de-precio.md) | Recepción de cambios de precio en el núcleo, sin rechazar lo que aún no se conoce | Aceptada |
| [0051](0051-catalogo-de-productos-codigos-y-unidades.md) | Catálogo de productos, códigos únicos por negocio y unidad base fija | Aceptada |
| [0048](0048-cambios-hacia-la-caja-con-cursor.md) | Cambios hacia la caja con cursor numerado por negocio, tombstones y aplicación atómica | Aceptada |
| [0054](0054-credencial-de-dispositivo-en-sync-push.md) | Credencial de dispositivo `<tenantId>.<secreto>` en `/sync/push`, con revocación | Aceptada |
| [0049](0049-costo-promedio-en-el-servidor.md) | Costo promedio ponderado móvil, recalculado en el servidor desde el libro | Aceptada |
| [0055](0055-revision-de-cuarentena-y-discrepancias.md) | Revisión de cuarentena y discrepancias con resoluciones de solo agregar y aviso por el pull | Aceptada |
| [0056](0056-precio-impuesto-y-claves-sat-del-producto.md) | Precio con IVA incluido, impuesto y claves SAT del producto, publicados a las cajas | Aceptada |
| [0057](0057-alta-de-productos-en-la-caja.md) | Alta de productos en la caja, con PIN del dueño, existencia como movimiento y outbox en una transacción | Aceptada |
| [0058](0058-panel-de-modificacion-de-productos.md) | Panel de modificación de productos: borrado lógico, revisión optimista, unidad bloqueada con movimientos y precio e inventario por sus servicios | Aceptada |
| [0060](0060-tablero-de-indicadores-y-mas-vendidos.md) | Tablero «Resumen del negocio» en la caja: periodos en America/Mexico_City, costo promedio, permisos por turno, gráficas SVG y exportación sin librerías | Aceptada |
| [0059](0059-pedido-al-proveedor-en-la-caja.md) | Pedido al proveedor en la caja: documento local sin movimiento de inventario, borrador y enviado inmutable, códigos del proveedor, Excel con `exceljs` y PDF con la impresión de Electron | Aceptada |
| [0061](0061-rediseno-de-la-caja-y-herramientas-del-dueno.md) | Rediseño de la caja y herramientas del dueño | Aceptada |
| [0062](0062-importacion-de-catalogo-y-cambio-masivo-de-precios.md) | Importación de catálogo y cambio masivo de precios en el núcleo | Aceptada |
| [0063](0063-bitacora-de-faltantes-y-letra-del-ticket.md) | Bitácora de faltantes con PDF y gráficas, y fuente y tamaño de letra del ticket | Aceptada |
| [0064](0064-pantallas-de-catalogo-del-panel.md) | Pantallas de catálogo del panel: Server Components y Server Actions, paginación por desplazamiento, importación en dos pasos y cambio masivo con vista previa | Aceptada |
| [0065](0065-etiquetas-de-anaquel-en-pdf.md) | Etiquetas de anaquel en PDF: `POST /labels` con OpenPDF, EAN-13 o Code 128 y formato detrás de `LabelLayout` | Aceptada |
| [0066](0066-prueba-de-punta-a-punta-sin-internet.md) | Prueba de punta a punta sin internet: Java levanta el núcleo con PostgreSQL, Node ejecuta la sincronización real de la caja con cortes de red y reenvíos | Aceptada |
| [0067](0067-proveedores-en-el-producto-faltantes-editables-y-busqueda-de-ventas.md) | Proveedores y «Pedir más» en el producto, faltantes editables, nombre y moneda del ticket, y búsqueda de ventas en «Resumen» | Aceptada |
| [0068](0068-listas-de-precios-de-proveedores-y-comparador.md) | Listas de precios de proveedores y comparador: lista vigente reemplazada en una transacción, columnas recordadas, IVA preguntado, ligado por código, barras o a mano, comparación por unidad base y un borrador por proveedor con PDF | Aceptada |
| [0069](0069-lectura-de-catalogos-en-papel-con-claude.md) | Lectura de catálogos de proveedor en papel con Claude, revisión humana de cada fila y CSV para la caja | Aceptada |
| [0070](0070-fondo-de-caja-al-entrar-y-corte-al-salir.md) | Fondo de caja al entrar, «Solo administrar» para el dueño y pregunta de corte al cerrar la caja, decidida en el proceso principal | Aceptada |
| [0071](0071-exportacion-del-catalogo-completo.md) | Exportación del catálogo completo en PDF, Excel y CSV: solo el dueño, margen bruto y neto con enteros, CSV con BOM y PDF horizontal desde un archivo temporal | Aceptada |
| [0072](0072-estado-de-resultados-y-gastos-de-operacion.md) | Estado de resultados antes de ISR y sin IVA, gastos de operación inmutables con anulación, pagados de la caja sin contarlos dos veces, y «Resumen» por grupos | Aceptada |
| [0073](0073-reporte-ilustrado-del-negocio-en-pdf.md) | Reporte ilustrado del negocio en un solo PDF: solo el dueño, datos del mismo servicio del tablero, gráficas SVG a mano con enteros, «qué significa» bajo cada una y carta vertical desde un archivo temporal | Aceptada |
| [0074](0074-modificar-y-eliminar-el-proveedor-de-un-producto.md) | Modificar y eliminar el proveedor de un producto desde su panel: cambio de proveedor en una transacción, borradores intactos salvo que el dueño pida quitarlo y pedidos enviados nunca tocados | Aceptada |
| [0075](0075-preguntar-si-imprimir-el-ticket.md) | Preguntar si imprimir el ticket después de cada venta: preferencia en el diseño del ticket («Preguntar siempre» de fábrica), venta guardada antes de la pregunta, impresión anotada en la bitácora y ticket impreso después desde «Reimprimir» o «Ventas» | Aceptada |
| [0076](0076-captura-de-ventas-de-un-dia-atrasado.md) | Captura de las ventas de un día atrasado: el día se elige al entrar con autorización del dueño, caja aparte con corte suplementario, `business_day` en la venta y el inventario, `businessDate` opcional en el contrato y la regla del SAT | Aceptada; la caja aparte y el día ya cortado los reemplaza la 0078 |
| [0077](0077-cotizaciones-en-la-caja.md) | Cotizaciones en la caja: panel propio, tablas aparte sin inventario ni ventas, precios copiados, vigencia de 15 días calculada, historial de solo agregar, precio cotizado al convertir mientras esté vigente y ticket «COTIZACIÓN» | Aceptada |
| [0078](0078-retomar-la-caja-sin-corte-de-un-dia-atrasado.md) | Retomar la caja sin corte de un día atrasado: cada sesión guarda su día, elegir un día con caja sin corte retoma esa misma sesión (mismo id y fondo), un día ya cortado pide marcar una captura suplementaria ligada a su corte con el corte corregido del día, y la caja de hoy nunca se mezcla | Aceptada |
| [0079](0079-productos-equivalentes-entre-catalogos.md) | Productos equivalentes entre catálogos: reglas sin internet (sinónimos, medidas en enteros, conflictos y puntaje), decisiones de solo agregar por proveedor y código, IA opcional que nunca recibe costos ni decide, comparador por grupo y PDF de hasta 4 hojas en el lector | Aceptada |
| [0080](0080-factura-global.md) | Factura global mensual con vista previa: un periodo vivo por global, una venta en una sola global (índice parcial y candado compartido con la individual), ventas tardías a la siguiente y la factura propia posterior marcada para cancelar con motivo 04 | Aceptada |
| [0081](0081-nucleo-en-cloud-run-y-base-en-supabase.md) | Núcleo en Cloud Run (mínimo 0 instancias), PostgreSQL en Supabase Free por el pooler en modo sesión y respaldos en Cloudflare R2, todo con Terraform y $0 al mes; reemplaza el VPS del ADR 0013 | Aceptada |
| [0082](0082-cancelacion-y-nota-de-credito.md) | Cancelación de CFDI con estado asíncrono y nota de crédito por devolución: estado en la misma fila con consulta bajo demanda, motivos por tipo de CFDI, sustituta timbrada antes del motivo 01, índice parcial de una factura viva por venta, nada se borra y una nota de crédito por devolución ligada a la factura o a la global | Aceptada |
| [0083](0083-despliegue-automatico-y-respaldos-cifrados.md) | Despliegue automático con Workload Identity Federation, Flyway en el workflow, aprobación manual y regreso a la revisión anterior; respaldo diario cifrado con `age` en R2 con retención por ciclo de vida, prueba de restauración en CI y monitoreo cada hora | Aceptada |
| [0084](0084-productos-dados-de-baja-liberan-nombre-y-codigos.md) | Un producto dado de baja libera sus códigos a un historial de solo agregar, el nombre sigue sin ser único, reactivar nunca roba un código y pide otro nombre si choca, y la pantalla «Dados de baja» solo para el dueño | Aceptada |
| [0085](0085-cancelar-la-entrega-2.md) | Se cancela la Entrega 2 (terminal de tarjeta integrada): la tarjeta se sigue tecleando en la terminal en modo normal con folio, RF-041 a RF-045 cancelados y F4-01 deja de depender de E2-09 | Aceptada |
| [0086](0086-vender-por-importe-lo-que-se-mide.md) | Vender por importe lo que se pesa o se mide: la cantidad más grande cuyo importe de línea no pasa lo pedido, al precio que cobra la línea, F3 cambia entre cantidad e importe y la caja recuerda el modo por producto | Aceptada |
| [0087](0087-comparador-con-iva-y-grafico.md) | El comparador de proveedores muestra cada costo con IVA (y sin IVA debajo) a la tasa del producto, con la base de IVA guardada por artículo de la lista; resumen de ahorro y mejor proveedor, barras horizontales por producto, filtros y listas viejas marcadas | Aceptada |
| [0088](0088-alta-de-producto-vinculada-a-la-lista-del-proveedor.md) | Un producto nuevo cuyo código está en la lista de un proveedor ofrece vincularlo con «Sí» o «No» (solo el dueño): llena el costo con enteros desde la base sin IVA de la lista y escribe el vínculo y el código del proveedor en la misma transacción del alta | Aceptada |
| [0089](0089-proveedores-con-condiciones-y-pedidos-sugeridos.md) | Proveedores con días de crédito y de entrega que viajan en `supplier.upserted`, módulo `purchasing` en el núcleo (V20) que guarda proveedores, códigos, pedidos enviados y niveles, el proveedor regresa a las cajas por el feed, punto de reorden entre mínimo y máximo con `reorder_level.set`, y el reporte «Reorden» calculado en la caja que crea borradores por proveedor | Aceptada |
| [0090](0090-recepcion-de-mercancia-contra-el-pedido.md) | La mercancía se recibe contra el pedido enviado en una o varias recepciones de solo agregar, con costo real antes de IVA y folio del documento; cada renglón entra al libro como `purchase` con su costo, las diferencias se señalan sin rechazar, y el núcleo guarda la recepción en `purchasing` (V21) y la entrada por la API de `inventory` | Aceptada |
| [0091](0091-portal-de-autofactura.md) | Portal público de autofactura: código de 12 caracteres derivado del id de la venta + total, política RLS de solo lectura para encontrar la venta sin sesión, reto de trabajo propio firmado en lugar de CAPTCHA, límites por código e IP, mes de la venta como plazo y ventas en global enviadas a la tienda | Aceptada |
| [0092](0092-clientes-y-aviso-de-privacidad.md) | Clientes en el núcleo y en la caja (también sin internet): sin aviso de privacidad aceptado no se guarda nada, la bitácora anota campos y no valores, gana la revisión más alta, el borrado vacía los datos y deja la fila, y el historial lee ventas, devoluciones y facturas solo para leer | Aceptada |
| [0093](0093-venta-en-global-ajuste-por-negocio.md) | Qué hacer con una venta que ya va en una global timbrada es un ajuste de cada negocio (`refuse`, `store_only` por omisión, `allow`) que solo cambia el dueño y queda en la bitácora; una global que se timbra siempre rechaza | Aceptada |
| [0094](0094-cuentas-por-pagar-a-proveedores.md) | Cada recepción abre una cuenta por pagar de solo agregar con IVA por renglón y vencimiento según los días de crédito del proveedor de ese momento; un pago va contra una recepción y nunca pasa de su saldo, en efectivo sale de la caja abierta y cuenta en el corte, por transferencia no; antigüedad y estado de cuenta en «Por pagar» (F5), y el núcleo los guarda en `purchasing` (V22) | Aceptada |
| [0095](0095-complementos-de-pago.md) | Complementos de pago: un pago por complemento contra una factura PPD, el UUIDv7 del pago como llave de idempotencia, el saldo siempre calculado y el IVA en proporción al pago | Aceptada |
| [0096](0096-conteos-ciclicos-y-niveles-en-bloque.md) | Conteos cíclicos ciegos de hasta 100 productos (búsqueda, clase A por valor vendido, al azar o lo bajo) que guardan la existencia al empezar y marcan lo que se movió; al aprobarse cada diferencia es un ajuste «Conteo cíclico» con `stock.adjusted`, sin tipos nuevos; mínimos y máximos de varios productos con una sola aprobación | Aceptada |
| [0097](0097-apartados-credito-y-abonos.md) | Crédito con límite y abonos en un libro de solo agregar con antigüedad FIFO, límite sin internet con PIN del dueño cuando el saldo puede estar viejo, y apartados que reservan aparte del libro de inventario y se vuelven venta al entregar | Aceptada |
| [0098](0098-avisos-compactos-y-menu-agrupado.md) | Los avisos de la caja van en una franja propia, cada uno en una línea con «ver más» (los críticos no se cierran); la barra superior va en una fila con menús Venta, Clientes, Inventario, Caja, Dueño y Salir, cada opción con su tecla, y Clientes, Apartados y Por cobrar ganan `Mayús F5`, `F6` y `F7` | Aceptada |
| [0099](0099-ticket-del-corte-de-caja.md) | El ticket del corte sale de las mismas lecturas que el corte y el F11 (sesión como alcance), con conteo por billete, efectivo por origen, ventas brutas y netas con y sin IVA, cancelaciones, indicadores y utilidad; el dueño elige preguntar, siempre o nunca y corto o completo, y la cajera no ve costo ni utilidad salvo que el dueño lo permita | Aceptada |
| [0100](0100-ventas-canceladas-fuera-del-resumen-y-ventas-del-dia.md) | Una venta devuelta completa antes del final del periodo no cuenta ni como venta ni como devolución en «Resumen», el estado de resultados y el reporte diario (regla SQL compartida); si se cancela en otro periodo, ese periodo la ve como devolución; «Ventas del día» lista cada ticket del día o de la caja abierta con estado, acciones y totales por forma de pago que cuadran con el corte | Aceptada |
| [0101](0101-club-de-maestros.md) | Club de maestros: listas de precios por cliente que nunca bajan del costo con IVA, puntos por lo pagado (crédito al abonarse, nada bajo el margen mínimo) que se canjean como método de pago `points` sin bajar del costo, y un libro de puntos de solo agregar en la caja y en el núcleo, con devoluciones proporcionales y vencimiento opcional | Aceptada |
| [0102](0102-varias-piezas-al-agregar-un-producto.md) | `12*` antes de escanear o buscar agrega 12 del siguiente producto (piezas enteras, lo medido sin volver a preguntar salvo que pase lo usual) y se usa una vez; `*` con la caja vacía o `Mayús F3` cambian la cantidad de la línea seleccionada | Aceptada |
| [0103](0103-costos-con-iva-en-el-resumen.md) | Los costos de «Resumen» (costo de lo vendido, utilidad, costo unitario de «Más vendidos», inventario, exportaciones, reporte ilustrado y ticket del corte) van con el IVA de cada producto, en enteros, con la cifra sin IVA debajo; el margen compara con IVA contra con IVA; el estado de resultados sigue sin IVA y muestra el costo con IVA al lado | Aceptada |
| [0104](0104-revision-del-dia-de-pedido.md) | Revisión del día de pedido: días de la semana (globales y por proveedor), a quién y cuándo preguntar con un aviso que no interrumpe la venta, productos en su punto de reorden o agotados que se venden, «Sí, pedir» al borrador del proveedor con `orderMore` y respuestas por día para retomar; el mínimo de F10 es el mismo de F2-12 | Aceptada |
| [0105](0105-actualizar-la-caja-sin-perder-datos.md) | Actualizar la caja sin perder ni descuadrar datos: prueba permanente que migra bases como las de 0.2.11, 0.2.15 y 0.2.24 y compara cada fila y cifra, huella de las migraciones publicadas, copia `pos.before-update-…` antes de migrar (no migra sin ella) y teclas del dueño que una versión nueva ya no reinicia | Aceptada |
| [0106](0106-venta-por-paquete.md) | Un producto puede tener hasta 10 presentaciones (paquete, caja o bolsa) con unidades, código y precio propios opcionales; al agregarlo se elige «Pieza» o la presentación y el código del paquete la agrega directo; la línea sigue en la unidad base con el precio del paquete repartido por pieza (regla compartida con el núcleo), así el inventario, las devoluciones, el corte y la sincronización no cambian; los kits de productos distintos quedan fuera | Aceptada |
| [0107](0107-mover-venta-a-otro-dia.md) | Una venta cobrada se mueve a otro día (hoy o la ventana de captura atrasada) con un registro de solo agregar que gana el último; el dinero se queda en el corte que la cobró y ningún corte cambia; una venta con devolución no se mueve; la devolución hecha en una captura atrasada cuenta en el día de esa captura, lo que quita el neto negativo | Aceptada |
| [0108](0108-una-sola-caja-a-la-vez.md) | La caja pide el candado de una sola instancia antes de abrir la base: una segunda copia enfoca la primera y se cierra, así dos cajas nunca migran la misma base a la vez; el error de arranque muestra su causa | Aceptada |
