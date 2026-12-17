# Entrega 1: Reemplazar a Eleventa

Duración estimada: 170 horas. Reparto: Claude escribe y explica; tú revisas, pruebas y apruebas.

## Hito E1-A: Caja base

### E1-01 · Esqueleto de la caja en Electron
- **Objetivo:** la caja abre con React y TypeScript, con la pantalla separada del proceso principal.
- **Conceptos:** [Electron], [Seguridad en Electron], [Vite]
- **Claude / tú:** Claude crea el proyecto con `contextIsolation`. Tú lo ejecutas en esta PC y en Windows 10.
- **Pruebas:** Vitest y una prueba de arranque con Playwright.
- **Criterios:** la pantalla no accede a Node de forma directa.
- **Depende de:** F0-02 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Qué hace el proceso principal? (2) ¿Para qué sirve `preload`? (3) ¿Qué riesgo evita `contextIsolation`?
- **Entrevista:** (1) ¿Electron o PWA para un POS? (2) ¿Cómo se comunican procesos en Electron?

### E1-02 · SQLite local y migraciones
- **Objetivo:** la caja crea y actualiza su base local al arrancar.
- **Conceptos:** [SQLite], [WAL]
- **Claude / tú:** Claude escribe `LocalStore` y sus migraciones. Tú apagas la app durante una escritura.
- **Pruebas:** migración de una base vieja y recuperación tras cierre abrupto.
- **Criterios:** modo WAL activo y sin pérdida tras un cierre forzado.
- **Depende de:** E1-01 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Qué aporta WAL? (2) ¿Qué pasa si falla una migración? (3) ¿Por qué SQLite y no un JSON?
- **Entrevista:** (1) ¿Qué significa ACID? (2) ¿Cómo actualizas el esquema en clientes sin conexión?

### E1-03 · Interfaces de hardware y falsos
- **Objetivo:** la caja funciona sin hardware usando implementaciones falsas.
- **Conceptos:** [Interfaces en TypeScript]
- **Claude / tú:** Claude define `PrinterProvider`, `CashDrawer`, `ScaleProvider` y `CardTerminal`. Tú revisas que la pantalla no dependa del hardware.
- **Pruebas:** unitarias con falsos que registran bytes.
- **Criterios:** la venta completa corre con falsos.
- **Depende de:** E1-01 · **Estimación:** 3 h
- **Autoevaluación:** (1) ¿Qué ganas con una interfaz? (2) ¿Falso o mock? (3) ¿Cómo agregarías una báscula USB?
- **Entrevista:** (1) Explica la inversión de dependencias. (2) ¿Cómo pruebas código que usa hardware?

### E1-04 · Login con PIN en la caja
- **Objetivo:** cada persona entra con su PIN, con o sin internet.
- **Conceptos:** [Argon2], [Almacenamiento seguro]
- **Claude / tú:** Claude escribe registro y verificación. Tú pruebas con la red apagada.
- **Pruebas:** bloqueo tras 5 errores y entrada sin red.
- **Criterios:** cumple RF-009 y la llave del dispositivo queda protegida.
- **Depende de:** E1-02, F0-15 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Dónde se guarda la credencial del dispositivo? (2) ¿Cuándo aplica una baja? (3) ¿Por qué bloquear intentos?
- **Entrevista:** (1) ¿Cómo autenticas sin servidor disponible? (2) ¿Cómo limitas ataques de fuerza bruta?

## Hito E1-B: Venta

### E1-05 · Dinero y cantidades
- **Objetivo:** TypeScript y Java calculan igual importes por línea.
- **Conceptos:** [BigInt], [multiplyExact]
- **Claude / tú:** Claude escribe ambas librerías. Tú agregas casos de cable y tornillo.
- **Pruebas:** casos compartidos en JUnit y Vitest, incluido $40.94.
- **Criterios:** cumple ADR 0011 y RNF-10.
- **Depende de:** F0-23 · **Estimación:** 5 h
- **Autoevaluación:** (1) ¿Por qué 3.275 m × $12.50 da 4094 centavos? (2) ¿Qué es redondeo half up? (3) ¿Por qué `BigInt` en la multiplicación?
- **Entrevista:** (1) ¿Cómo representas dinero? (2) ¿Dónde redondeas: por línea o en el total?

### E1-06 · IVA incluido y totales
- **Objetivo:** cada línea guarda subtotal, IVA y total, listos para facturar.
- **Conceptos:** [CFDI 4.0], [Facturapi]
- **Claude / tú:** Claude escribe el cálculo. Tú comparas 10 casos con el contador o con Facturapi en modo de prueba.
- **Pruebas:** casos compartidos con 16%, 0% y exento.
- **Criterios:** el desglose coincide con lo que acepta Facturapi.
- **Depende de:** E1-05 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Cómo extraes el IVA de un precio incluido? (2) ¿Exento o tasa 0%? (3) ¿Por qué guardar el IVA por línea?
- **Entrevista:** (1) ¿Cómo validas cálculos contra un sistema externo? (2) ¿Cómo manejas cambios de tasa en el tiempo?

### E1-07 · Pantalla de venta
- **Objetivo:** escanear o buscar agrega un producto en menos de 100 ms.
- **Conceptos:** [React], [FTS5]
- **Claude / tú:** Claude escribe la pantalla y la búsqueda local. Tú pruebas con tu lector.
- **Pruebas:** Playwright y medición con 5,000 productos.
- **Criterios:** cumple RF-011, RNF-02 y RNF-13, y se opera con teclado.
- **Depende de:** E1-02, E1-05 · **Estimación:** 5 h
- **Autoevaluación:** (1) ¿Cómo distingues escaneo de tecleo? (2) ¿Qué es un índice FTS? (3) ¿Por qué medir en la PC de la tienda?
- **Entrevista:** (1) ¿Cómo mides rendimiento en un cliente? (2) ¿Qué causa renders innecesarios en React?

### E1-08 · Venta por peso y por metro
- **Objetivo:** el cajero captura kilos o metros y ve el importe antes de agregar.
- **Conceptos:** [Patrón Strategy]
- **Claude / tú:** Claude escribe `ManualScaleProvider` y la confirmación. Tú pruebas teclear 125 en lugar de 1.25.
- **Pruebas:** unitarias con límites e integración de la línea.
- **Criterios:** cumple RF-012 y pide confirmar cantidades fuera del límite.
- **Depende de:** E1-07, E1-03 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Qué pasa si se teclea 125 kg? (2) ¿Por qué mostrar el importe? (3) ¿Qué cambia con una báscula USB?
- **Entrevista:** (1) ¿Cómo aplicarías Strategy aquí? (2) ¿Cómo diseñas una interfaz a prueba de errores?

### E1-09 · Artículo varios y listas de precio
- **Objetivo:** se vende algo sin alta y se aplica precio de mayoreo con permiso.
- **Conceptos:** [Autorización en la caja]
- **Claude / tú:** Claude escribe la opción y la bitácora. Tú decides quién tiene permiso.
- **Pruebas:** unitarias de permisos y registro.
- **Criterios:** cumple RF-003 y RF-013.
- **Depende de:** E1-07, E1-04 · **Estimación:** 3 h
- **Autoevaluación:** (1) ¿Qué riesgo tiene el precio libre? (2) ¿Cómo se revisa después? (3) ¿Qué pasa con su clave SAT al facturar?
- **Entrevista:** (1) ¿Cómo equilibras flexibilidad y control? (2) ¿Cómo detectas abuso de permisos?

### E1-10 · Máquina de estados de la venta
- **Objetivo:** ninguna venta se pierde si la PC se apaga.
- **Conceptos:** [Máquina de estados], [Transacciones en SQLite]
- **Claude / tú:** Claude escribe los estados y la recuperación. Tú apagas la PC en mitad de un cobro.
- **Pruebas:** transiciones válidas e inválidas, y recuperación al arrancar.
- **Criterios:** cumple RF-017 y ADR 0010.
- **Depende de:** E1-06 · **Estimación:** 5 h
- **Autoevaluación:** (1) ¿Por qué guardar antes de cobrar? (2) ¿Una venta pendiente cuenta en el corte? (3) ¿Qué ve el cajero al reiniciar?
- **Entrevista:** (1) ¿Cuándo usas una máquina de estados? (2) ¿Cómo garantizas consistencia ante fallas?

### E1-11 · Efectivo, transferencia y pago mixto
- **Objetivo:** se cobra con una o varias formas de pago y se calcula el cambio.
- **Conceptos:** [Teclado en React]
- **Claude / tú:** Claude escribe la pantalla de cobro. Tú simulas compras reales.
- **Pruebas:** suma de pagos igual al total y Playwright.
- **Criterios:** cumple RF-014 y RF-015.
- **Depende de:** E1-10 · **Estimación:** 5 h
- **Autoevaluación:** (1) ¿Cómo se valida la suma? (2) ¿Quién recibe el cambio en un pago mixto? (3) ¿Qué se guarda de una transferencia?
- **Entrevista:** (1) ¿Cómo modelas pagos múltiples? (2) ¿Qué invariante protege un agregado de venta?

### E1-12 · Tarjeta tecleada con folio
- **Objetivo:** el cajero cobra en la terminal normal y captura el folio.
- **Conceptos:** [PCI DSS]
- **Claude / tú:** Claude escribe `ManualTerminal`. Tú haces un cobro real pequeño cuando tengas la terminal.
- **Pruebas:** folio obligatorio y separación en el corte.
- **Criterios:** cumple RF-016 y no se captura ningún dato de tarjeta.
- **Depende de:** E1-11, E1-03 · **Estimación:** 2 h
- **Autoevaluación:** (1) ¿Qué datos no se guardan nunca? (2) ¿Qué pasa si el folio está mal? (3) ¿Cómo se concilia después?
- **Entrevista:** (1) ¿Qué es el alcance PCI? (2) ¿Cómo lo reduces?

### E1-13 · Ticket ESC/POS
- **Objetivo:** se imprime un ticket con folio, IVA y datos del negocio.
- **Conceptos:** [ESC/POS]
- **Claude / tú:** Claude escribe el generador de bytes y la salida hacia Windows. Tú pruebas con la TM-T20.
- **Pruebas:** bytes esperados con el falso y prueba manual en hardware.
- **Criterios:** cumple RF-018 y permite reimprimir.
- **Depende de:** E1-10 · **Estimación:** 5 h
- **Autoevaluación:** (1) ¿Qué es un comando ESC/POS? (2) ¿Qué pasa si falta papel? (3) ¿Por qué un folio corto?
- **Entrevista:** (1) ¿Cómo pruebas una salida binaria? (2) ¿Cómo manejas fallas de un periférico?

### E1-14 · Cajón y prueba de hardware
- **Objetivo:** el cajón abre solo después de guardar una venta en efectivo.
- **Conceptos:** [Comando de cajón]
- **Claude / tú:** Claude escribe el comando. Tú pruebas caja, impresora, cajón y lector juntos.
- **Pruebas:** orden de llamadas con falsos y lista de comprobación física.
- **Criterios:** el cajón no abre si la venta no se guardó.
- **Depende de:** E1-13, E1-11 · **Estimación:** 3 h
- **Autoevaluación:** (1) ¿Por qué el cajón pasa por la impresora? (2) ¿Quién puede abrirlo sin venta? (3) ¿Cómo se audita esa apertura?
- **Entrevista:** (1) ¿Cómo pruebas integración con hardware? (2) ¿Qué harías si falla solo en la tienda?

### E1-15 · Devoluciones
- **Objetivo:** una devolución con ticket se autoriza y regresa por el mismo medio.
- **Conceptos:** [Transacción compensatoria]
- **Claude / tú:** Claude escribe el flujo con la regla estándar. Tú revisas los casos con tu familia.
- **Pruebas:** parcial, mixta, más de 30 días y granel cortado.
- **Criterios:** cumple RF-019 y nunca devuelve más de lo vendido.
- **Depende de:** E1-11 · **Estimación:** 6 h
- **Autoevaluación:** (1) ¿Por qué no se edita la venta? (2) ¿Cómo se reparte un pago mixto? (3) ¿Qué pasa con el inventario?
- **Entrevista:** (1) ¿Qué es una transacción compensatoria? (2) ¿Cómo modelas una devolución parcial?

### E1-39 · Editar precio de un producto en la caja
- **Objetivo:** el dueño cambia el precio de un producto ya dado de alta, sin tocar las ventas hechas ni la que está en curso.
- **Conceptos:** [Autorización en la caja], [Transacciones en SQLite]
- **Claude / tú:** Claude escribe el diálogo (F7, y F8 desde el inventario), la regla de permisos y el contrato `product.price_changed`. Tú pruebas con productos reales y decides si el cajero puede pedirlo con el PIN del dueño.
- **Pruebas:** permisos por rol, precios inválidos (cero, negativo, demasiados decimales), bitácora con intentos negados, outbox en la misma transacción, ventas cerradas intactas y total de una venta nueva con el precio nuevo.
- **Criterios:** cumple RF-040 y ADR 0047; escalas del ADR 0011; el servidor lo procesa en E1-17.
- **Depende de:** E1-07, E1-04, E1-16 · **Estimación:** 3 h
- **Autoevaluación:** (1) ¿Por qué la venta en curso conserva el precio de sus líneas? (2) ¿Qué se anota cuando un cajero se equivoca de PIN? (3) ¿Por qué el precio anterior viaja en la operación?
- **Entrevista:** (1) ¿Cómo cambias un precio sin reescribir la historia? (2) ¿Cómo evitas que dos cambios se pisen?

### E1-40 · Recepción de cambios de precio en el núcleo
- **Objetivo:** el núcleo guarda, audita y anuncia los cambios de precio que hace la caja, aunque todavía no conozca el producto.
- **Conceptos:** [Idempotencia], [Outbox transaccional]
- **Claude / tú:** Claude escribe la tabla, el recorder y las pruebas. Tú decides qué ves en la revisión de discrepancias (E1-19).
- **Pruebas:** Testcontainers: aceptado, duplicado por `op_id` y por `changeId`, concurrencia, producto desconocido, discrepancia, aislamiento entre negocios, auditoría atómica y los casos de `packages/contracts`.
- **Criterios:** cumple RF-022 y RF-040; ADR 0053.
- **Depende de:** E1-17, E1-39 · **Estimación:** 3 h
- **Autoevaluación:** (1) ¿Por qué no se rechaza un cambio de un producto desconocido? (2) ¿Qué marca una discrepancia? (3) ¿Por qué el registro no se actualiza?
- **Entrevista:** (1) ¿Cómo garantizas idempotencia con dos llaves? (2) ¿Cómo evitas que dos escritores concurrentes se pisen?

### E1-41 · Credencial de dispositivo en `/sync/push`
- **Objetivo:** solo una caja enrolada puede enviar, y solo sus propios lotes; una caja perdida se da de baja y deja de enviar.
- **Conceptos:** [Autenticación de dispositivos], [Revocación de credenciales]
- **Claude / tú:** Claude escribe el filtro, la revocación y las pruebas, y el cambio mínimo de la caja para guardar y enviar la credencial. Tú das de baja una caja de prueba y compruebas que deja de enviar.
- **Pruebas:** Testcontainers con las pruebas de E1-17 reescritas con la credencial real, y casos de credencial válida, inválida, revocada, de otro negocio, `registerId` que no coincide y aislamiento entre negocios; Vitest del transporte de la caja.
- **Criterios:** cumple RF-021; ADR 0054. Retira el permiso temporal `sync.push` por rol.
- **Depende de:** E1-17, F0-15 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Por qué el negocio viaja dentro de la credencial? (2) ¿Por qué un 403 y no un 401 cuando el lote nombra otra caja? (3) ¿Qué pasa con las ventas de una caja dada de baja?
- **Entrevista:** (1) ¿Cómo autenticas un dispositivo sin usuario? (2) ¿Cómo revocas una credencial sin esperar a que caduque?

### E1-42 · Alta de nuevos productos en la caja
- **Objetivo:** el dueño da de alta, desde la venta y sin internet, un producto que no está en el catálogo, con su unidad, precio, impuesto, costo, códigos de barras y existencia inicial.
- **Conceptos:** [Libro de movimientos], [Autorización en la caja], [Transacciones en SQLite]
- **Claude / tú:** Claude escribe el formulario (F5, y «Dar de alta» cuando la búsqueda no encuentra nada), la regla de permisos, el movimiento de saldo inicial y el contrato `product.created`. Tú pruebas con productos reales y con el lector de códigos.
- **Pruebas:** validaciones, permisos por rol y PIN, código repetido (también de un producto dado de baja), existencia inicial como movimiento del libro, bitácora, outbox en la misma transacción con reversa, ventas cerradas intactas, venta nueva con el producto recién creado, y un flujo de pantalla de punta a punta.
- **Criterios:** cumple RF-040 y ADR 0057; escalas del ADR 0011; unidad explícita; el servidor lo recibe en una tarea posterior.
- **Depende de:** E1-29, E1-39 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Por qué la existencia inicial es un movimiento y no una columna? (2) ¿Por qué el producto nace con su UUIDv7 en la caja? (3) ¿Por qué se revisa el código repetido antes de pedir el PIN?
- **Entrevista:** (1) ¿Cómo creas una entidad offline sin que dos dispositivos choquen? (2) ¿Cómo mantienes atómico un cambio que toca cuatro tablas?

### E1-43 · Panel de modificación de productos
- **Objetivo:** el dueño busca un producto y modifica su nombre, códigos, unidad, impuesto, costo y estado, cambia su precio y ajusta su inventario desde una sola pantalla, sin perder el historial.
- **Conceptos:** [Control de concurrencia optimista], [Borrado lógico], [Autorización en la caja]
- **Claude / tú:** Claude escribe el panel (F10 en la venta y desde el inventario), las reglas de cada campo y el contrato `product.updated`; el precio y el inventario reutilizan los servicios de E1-39 y E1-26. Tú decides qué ve un cajero y pruebas con productos reales.
- **Pruebas:** validaciones, permisos por rol y PIN, código repetido, unidad bloqueada con movimientos, bitácora con valor anterior y nuevo, outbox en la misma transacción con reversa, producto que cambió mientras se editaba, borrado lógico, ventas cerradas intactas y un flujo de pantalla de punta a punta.
- **Criterios:** cumple RF-008, RF-040 y ADR 0058; nunca se borra un producto ni se edita la existencia; el precio sigue usando `product.price_changed`.
- **Depende de:** E1-26, E1-39, E1-42 · **Estimación:** 5 h
- **Autoevaluación:** (1) ¿Por qué la unidad no se puede cambiar cuando hay movimientos? (2) ¿Cómo sabe el panel que el producto cambió mientras lo editabas? (3) ¿Por qué se da de baja en lugar de borrar?
- **Entrevista:** (1) ¿Qué es el control de concurrencia optimista y cuándo lo prefieres? (2) ¿Cómo modelas un borrado lógico sin romper la historia?

### E1-45 · Tablero de indicadores y más vendidos
- **Objetivo:** el dueño ve en la caja, sin internet, cómo va el negocio en un día, una semana, un mes, un año o un rango, contra el periodo anterior, con los más vendidos y lo que no se mueve, y se lo lleva a Excel o PDF.
- **Conceptos:** [Agregación en SQL], [Huso horario y cambio de horario], [Costo promedio ponderado], [Accesibilidad de gráficas]
- **Claude / tú:** Claude escribe las consultas, el cálculo del costo, el componente de gráficas, la pantalla (F11), el escritor de Excel, el PDF y los permisos (dueño completo; cajero solo su turno o con el PIN del dueño). Tú comparas los totales con el corte de Eleventa del mismo día y decides qué indicador sobra.
- **Pruebas:** cada indicador verificado a mano con datos sembrados (devolución, pago mixto, venta a medianoche en el límite de día, semana, mes y año, cambio de horario), venta cancelada o abierta que no cuenta, orden y empates de más vendidos, unidades medidas, producto sin costo, permisos y PIN, menos de 300 ms para un año con miles de ventas, Excel leído de vuelta, HTML del PDF y un flujo de pantalla de punta a punta con un PDF real.
- **Criterios:** cumple RF-049 y ADR 0060; dinero en centavos enteros y costos en `e6`, sin `float`; la fuente de verdad son las ventas cerradas, las devoluciones y el libro local; solo el dueño ve costos, utilidad y márgenes; sin dependencias nuevas.
- **Depende de:** E1-27, E1-28, E1-39 · **Estimación:** 6 h
- **Autoevaluación:** (1) ¿Por qué el día se mide con `America/Mexico_City` y no con el reloj de la computadora? (2) ¿Por qué una venta sin costo no entra a la utilidad en lugar de contarse con costo cero? (3) ¿Por qué el cajero ni siquiera recibe los costos en lugar de que la pantalla los esconda?
- **Entrevista:** (1) ¿Cómo agrupas ventas por día local cuando guardas UTC y hay cambio de horario? (2) ¿Cuándo calculas un indicador al leer y cuándo lo precalculas?

### E1-44 · Pedido al proveedor
- **Objetivo:** en la caja el dueño arma un pedido a un proveedor, lo guarda como borrador o lo marca como enviado, y saca un archivo de Excel o de PDF para mandarlo por correo o por WhatsApp, sin internet y sin mover el inventario.
- **Conceptos:** [Documento local sin movimiento], [Registro inmutable], [Autorización en la caja], [Generación de archivos]
- **Claude / tú:** Claude escribe los proveedores mínimos con sus códigos por producto, la pantalla (Mayús+F11 en la venta y F11 en la administración), los mínimos con su sugerencia, los archivos (Excel con `exceljs`, PDF con la impresión de Electron) y los contratos `supplier.upserted`, `supplier_product.upserted` y `purchase_order.sent`. Tú pruebas con un proveedor y un pedido reales, abres los archivos en Excel y en el visor de PDF de la tienda, y los mandas por WhatsApp.
- **Pruebas:** búsqueda por nombre, por código de barras y por código del proveedor, códigos repetidos, totales sin decimales, borrador, reabrir y enviado inmutable (también con SQL a mano), que no se mueva la existencia, permisos por rol y PIN, bitácora y outbox en la misma transacción con reversa, el contrato con casos válidos y rechazos, el Excel leído de vuelta con la misma librería, el HTML que se imprime a PDF y un flujo de pantalla de punta a punta que genera los dos archivos.
- **Criterios:** cumple ADR 0059; escalas del ADR 0011; unidad explícita; un pedido nunca mueve existencia (la recepción es F2-13); el servidor los recibe en F2-11 y F2-12, y el ADR dice cómo se transforma en ellas.
- **Depende de:** E1-26, E1-42, E1-43 · **Estimación:** 6 h
- **Autoevaluación:** (1) ¿Por qué un pedido no es un movimiento del libro? (2) ¿Por qué el renglón copia el nombre y el código en lugar de apuntar al producto? (3) ¿Por qué un pedido enviado ya no se puede editar, ni siquiera con SQL?
- **Entrevista:** (1) ¿Cómo generas un PDF sin una librería de PDF y cómo lo pruebas? (2) ¿Cómo modelas un documento que primero es borrador y luego historial?

### E1-47 · Un solo escritor de Excel
- **Objetivo:** el pedido al proveedor y el resumen del negocio salen del mismo módulo de Excel, con los mismos archivos de antes, y la caja deja de tener dos formas de escribir un `.xlsx`.
- **Conceptos:** [Refactor], [Decimales exactos], [Inyección de fórmulas]
- **Claude / tú:** Claude compara los dos exportadores, elige el escritor que garantiza decimales exactos, migra el otro, borra el código sobrante y lo justifica en una nota del ADR 0060. Tú abres los dos archivos en Excel y confirmas que se ven como antes.
- **Pruebas:** las de los dos exportadores siguen igual (lectura de vuelta, columnas, totales y números exactos) y se agrega la del módulo compartido: hojas, formatos, números grandes y con 4 decimales, caracteres especiales y textos como `=1+1` que salen como texto y nunca como fórmula; los flujos de punta a punta que generan el Excel y el PDF reales.
- **Criterios:** ADR 0060 (nota de E1-47); sin dependencias nuevas; una dependencia que sale del paquete de la caja; el dinero nunca pasa por `float`.
- **Depende de:** E1-44, E1-45 · **Estimación:** 2 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Cómo evitas que un texto que escribió una persona se ejecute como fórmula en una hoja de cálculo? (2) ¿Cuándo conviene escribir un formato de archivo a mano y cuándo usar una librería?

## Hito E1-C: Sincronización

### E1-16 · Envío desde la caja
- **Objetivo:** la caja sube lotes en orden y reintenta sola.
- **Conceptos:** [Retroceso exponencial]
- **Claude / tú:** Claude escribe `sync_outbox` y el sincronizador. Tú desconectas la red durante un envío.
- **Pruebas:** reintentos, orden y corte de red.
- **Criterios:** ninguna operación se pierde tras reconectar.
- **Depende de:** E1-10 · **Estimación:** 5 h
- **Autoevaluación:** (1) ¿Por qué `device_seq` y no el reloj? (2) ¿Qué es retroceso exponencial? (3) ¿Qué pasa si se envía dos veces?
- **Entrevista:** (1) ¿Cómo diseñas un cliente sin conexión? (2) ¿Qué es la consistencia eventual?

### E1-17 · Recepción en el núcleo
- **Objetivo:** el servidor recibe lotes de forma idempotente.
- **Conceptos:** [Idempotencia], [UNIQUE en PostgreSQL]
- **Claude / tú:** Claude escribe `POST /sync/push` y el registro de ventas. Tú reenvías un lote a mano.
- **Pruebas:** Testcontainers: lote duplicado y concurrente.
- **Criterios:** cumple RF-021.
- **Depende de:** E1-16, F0-10, F0-09 · **Estimación:** 6 h
- **Autoevaluación:** (1) ¿Dónde se aplica la unicidad? (2) ¿Por qué responder por operación? (3) ¿Qué pasa si falla la mitad?
- **Entrevista:** (1) ¿Cómo implementas idempotencia? (2) ¿Una o varias transacciones por lote?

### E1-18 · Cambios hacia la caja
- **Objetivo:** catálogo, precios y permisos llegan con cursor.
- **Conceptos:** [Paginación por cursor]
- **Claude / tú:** Claude escribe `GET /sync/pull` y su aplicación. Tú cambias un precio en el panel.
- **Pruebas:** cursor, reanudación y borrado lógico.
- **Criterios:** cumple RF-023.
- **Depende de:** E1-17, F0-19 · **Estimación:** 5 h
- **Autoevaluación:** (1) ¿Qué guarda el cursor? (2) ¿Por qué aplicarlo en una transacción? (3) ¿Cómo llega un producto dado de baja?
- **Entrevista:** (1) ¿Cursor o timestamp para sincronizar? (2) ¿Cómo manejas la replicación incremental?

### E1-19 · Discrepancias y cuarentena
- **Objetivo:** el dueño revisa diferencias sin perder ventas.
- **Conceptos:** [Dead letter queue]
- **Claude / tú:** Claude escribe la detección y la pantalla. Tú revisas una venta a precio viejo.
- **Pruebas:** discrepancia detectada y operación inválida en cuarentena.
- **Criterios:** cumple RF-022.
- **Depende de:** E1-17, E1-18 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Por qué no rechazar la venta? (2) ¿Discrepancia o cuarentena? (3) ¿Quién resuelve cada una?
- **Entrevista:** (1) ¿Qué es una dead letter queue? (2) ¿Cómo resuelves conflictos en sistemas distribuidos?

### E1-20 · Prueba de punta a punta sin internet
- **Objetivo:** se demuestra que no se duplican ni pierden ventas.
- **Conceptos:** [Playwright], [Testcontainers]
- **Claude / tú:** Claude escribe el escenario. Tú lo ejecutas y lees el resultado.
- **Pruebas:** 1,000 ventas sin red, reconexión y comparación de totales.
- **Criterios:** cumple RF-020, RNF-01 y RNF-05.
- **Depende de:** E1-19 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Qué simula la prueba? (2) ¿Qué comparas al final? (3) ¿Qué no cubre?
- **Entrevista:** (1) ¿Cómo pruebas fallas de red? (2) ¿Qué es ingeniería del caos?

## Hito E1-D: Caja y cortes

### E1-21 · Sesión de caja
- **Objetivo:** se abre con fondo y se registran entradas y salidas.
- **Conceptos:** [DDD: agregados]
- **Claude / tú:** Claude escribe `CashSession`. Tú simulas un día.
- **Pruebas:** una sola sesión abierta y cálculo del esperado.
- **Criterios:** cumple RF-024 y RF-025.
- **Depende de:** E1-11, E1-04 · **Estimación:** 5 h
- **Autoevaluación:** (1) ¿Por qué una sola sesión? (2) ¿Qué afecta el efectivo esperado? (3) ¿Quién autoriza una salida?
- **Entrevista:** (1) ¿Qué invariantes protege este agregado? (2) ¿Cómo evitas una doble apertura?

### E1-22 · Aviso de retiro parcial
- **Objetivo:** la caja avisa al pasar el límite de efectivo, sin frenar la venta.
- **Conceptos:** [Eventos en React]
- **Claude / tú:** Claude escribe el aviso. Tú defines el límite con tu familia.
- **Pruebas:** umbral exacto y salida que baja el nivel.
- **Criterios:** cumple RF-026.
- **Depende de:** E1-21 · **Estimación:** 2 h
- **Autoevaluación:** (1) ¿Por qué no bloquear? (2) ¿Cómo se registra el retiro? (3) ¿Por qué es configurable?
- **Entrevista:** (1) ¿Qué riesgo de negocio mitiga? (2) ¿Cómo diseñas alertas útiles?

### E1-23 · Corte con arqueo
- **Objetivo:** el corte diario compara lo esperado con lo contado.
- **Conceptos:** [Proyecciones]
- **Claude / tú:** Claude escribe el cálculo y la pantalla. Tú comparas con el corte de Eleventa.
- **Pruebas:** casos compartidos y diferencia con motivo.
- **Criterios:** cumple RF-027 y funciona sin internet.
- **Depende de:** E1-21, E1-12 · **Estimación:** 5 h
- **Autoevaluación:** (1) ¿Cómo se calcula el esperado? (2) ¿Qué es un arqueo? (3) ¿Por qué pedir motivo?
- **Entrevista:** (1) ¿Cómo garantizas que el corte sea correcto? (2) ¿Cómo reconcilias dos fuentes?

### E1-24 · Reporte por correo
- **Objetivo:** el dueño recibe el corte por correo, aunque se envíe tarde.
- **Conceptos:** [Spring Mail]
- **Claude / tú:** Claude escribe el envío. Tú configuras un proveedor con nivel gratuito.
- **Pruebas:** evento consumido una vez y correo simulado.
- **Criterios:** cumple RF-028, sin datos personales innecesarios.
- **Depende de:** E1-23, E1-17 · **Estimación:** 3 h
- **Autoevaluación:** (1) ¿Quién dispara el correo? (2) ¿Cómo evitas enviarlo dos veces? (3) ¿Por qué no WhatsApp ahora?
- **Entrevista:** (1) ¿Cómo diseñas notificaciones confiables? (2) ¿Qué es un consumidor idempotente?

## Hito E1-E: Inventario

### E1-25 · Movimientos por venta y devolución
- **Objetivo:** cada venta crea movimientos, en caja y en servidor.
- **Conceptos:** [Libro inmutable]
- **Claude / tú:** Claude escribe el libro y sus proyecciones. Tú vendes cable y revisas la existencia.
- **Pruebas:** suma igual a existencia y duplicados ignorados.
- **Criterios:** cumple RF-029 y RF-032.
- **Depende de:** E1-17, E1-15 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Por qué no un `UPDATE`? (2) ¿Qué es la proyección? (3) ¿Por qué permitir negativos?
- **Entrevista:** (1) ¿Libro de movimientos o columna de saldo? (2) ¿Qué es event sourcing?

### E1-26 · Ajustes y mermas
- **Objetivo:** el almacenista registra ajustes y mermas con motivo.
- **Conceptos:** [Control de acceso]
- **Claude / tú:** Claude escribe el flujo. Tú das de baja un rollo dañado de prueba.
- **Pruebas:** permisos y bitácora.
- **Criterios:** cumple RF-030.
- **Depende de:** E1-25, F0-12 · **Estimación:** 3 h
- **Autoevaluación:** (1) ¿Ajuste o merma? (2) ¿Cómo se corrige un ajuste erróneo? (3) ¿Quién puede hacerlo?
- **Entrevista:** (1) ¿Cómo auditas inventario? (2) ¿Cómo evitas fraude interno?

### E1-27 · Kardex y verificación
- **Objetivo:** el kardex coincide siempre con la existencia.
- **Conceptos:** [Window functions]
- **Claude / tú:** Claude escribe la consulta y la verificación nocturna. Tú lees el kardex de un producto.
- **Pruebas:** proyección reconstruida igual a la original.
- **Criterios:** cumple RF-031.
- **Depende de:** E1-25 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Qué muestra un kardex? (2) ¿Cómo calculas el saldo acumulado? (3) ¿Qué haces si difiere?
- **Entrevista:** (1) Explica una window function. (2) ¿Cómo optimizas una tabla que solo crece?

### E1-28 · Costo promedio
- **Objetivo:** el margen usa un costo promedio correcto, incluso con sincronización tardía.
- **Conceptos:** [Costo promedio ponderado]
- **Claude / tú:** Claude escribe el cálculo en el servidor. Tú revisas un ejemplo con dos compras.
- **Pruebas:** escala `e6` y venta recibida tarde.
- **Criterios:** cumple RF-033.
- **Depende de:** E1-25 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Cómo se calcula? (2) ¿Por qué en el servidor? (3) ¿Qué pasa con una venta tardía?
- **Entrevista:** (1) ¿Promedio, PEPS o UEPS? (2) ¿Cómo corriges datos derivados?

### E1-29 · Saldo inicial desde Eleventa
- **Objetivo:** existencias y ventas de Eleventa entran sin duplicar.
- **Conceptos:** [ETL]
- **Claude / tú:** Claude escribe el importador. Tú das los archivos reales, fuera del repositorio.
- **Pruebas:** sintéticos, doble importación y totales.
- **Criterios:** cumple RF-034 y los totales coinciden.
- **Depende de:** E1-25, F0-18 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Qué es `opening_balance`? (2) ¿Cómo marcas datos importados? (3) ¿Qué haces con filas inválidas?
- **Entrevista:** (1) ¿Cómo migras datos de un sistema heredado? (2) ¿Cómo validas una migración?

## Hito E1-F: Factura

### E1-30 · Cliente de Facturapi
- **Objetivo:** el núcleo crea facturas en modo de prueba, con llave cifrada por negocio.
- **Conceptos:** [Facturapi], [RestClient]
- **Claude / tú:** Claude escribe el cliente. Tú creas la cuenta y das la llave de prueba por variable de entorno.
- **Pruebas:** WireMock con errores y una prueba real en modo de prueba.
- **Criterios:** ninguna llave en el repositorio ni en logs.
- **Depende de:** F0-07 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Dónde vive la llave? (2) ¿Cómo manejas un error 5xx? (3) ¿Qué diferencia hay entre test y live?
- **Entrevista:** (1) ¿Cómo integras una API externa de forma confiable? (2) ¿Qué es un circuit breaker?

### E1-31 · Factura individual
- **Objetivo:** una venta sincronizada se factura y se guardan UUID, XML y PDF.
- **Conceptos:** [CFDI 4.0], [Facturas en Facturapi]
- **Claude / tú:** Claude escribe el flujo y la pantalla. Tú validas una factura con el contador.
- **Pruebas:** datos fiscales inválidos, reintento e idempotencia.
- **Criterios:** cumple RF-035, y producción queda bloqueada solo por los CSD.
- **Depende de:** E1-30, E1-17, E1-06 · **Estimación:** 6 h
- **Autoevaluación:** (1) ¿Qué datos exige CFDI 4.0? (2) ¿Por qué requiere estar sincronizada? (3) ¿Qué hace `invoice_state`?
- **Entrevista:** (1) ¿Cómo manejas una tarea con efectos externos? (2) ¿Cómo garantizas no timbrar dos veces?

### E1-32 · Factura global
- **Objetivo:** las ventas no facturadas de un periodo van a una global.
- **Conceptos:** [Referencia de Facturapi]
- **Claude / tú:** Claude prueba el objeto `global` y escribe el flujo. Tú confirmas periodicidad con el contador.
- **Pruebas:** excluye ventas ya facturadas y no incluye una venta dos veces.
- **Criterios:** cumple RF-036; si la API no lo permite, se actualiza el ADR 0012.
- **Depende de:** E1-31 · **Estimación:** 5 h
- **Autoevaluación:** (1) ¿Qué es una factura global? (2) ¿Qué ventas incluye? (3) ¿Qué pasa si un cliente pide factura después?
- **Entrevista:** (1) ¿Cómo manejas procesos por lotes con efectos externos? (2) ¿Cómo evitas doble procesamiento?

### E1-33 · Cancelación y nota de crédito
- **Objetivo:** se cancela una factura o se emite egreso por una devolución.
- **Conceptos:** [Cancelación CFDI]
- **Claude / tú:** Claude escribe ambos flujos. Tú revisas los motivos con el contador.
- **Pruebas:** estados de cancelación y egreso relacionado.
- **Criterios:** cumple RF-037 y RF-038 y el ADR 0082.
- **Depende de:** E1-31, E1-15 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Cancelar o nota de crédito? (2) ¿Por qué es asíncrono? (3) ¿Qué queda en la bitácora?
- **Entrevista:** (1) ¿Cómo modelas estados de un proceso externo? (2) ¿Cómo manejas webhooks fallidos?

## Hito E1-G: Reportes y salida

### E1-34 · Reportes básicos
- **Objetivo:** el dueño ve ventas, ticket promedio, margen, agotados y productos sin venta.
- **Conceptos:** [Agregaciones SQL], [Índices]
- **Claude / tú:** Claude escribe consultas y pantallas. Tú comparas con Eleventa.
- **Pruebas:** datos sintéticos con totales conocidos.
- **Criterios:** cumple RF-039 y RNF-03.
- **Depende de:** E1-28, E1-23 · **Estimación:** 5 h
- **Autoevaluación:** (1) ¿Qué es ticket promedio? (2) ¿Cómo calculas margen? (3) ¿Qué índice ayuda aquí?
- **Entrevista:** (1) ¿Cómo lees un `EXPLAIN`? (2) ¿Cuándo usas una vista materializada?

### E1-35 · Respaldo de la caja
- **Objetivo:** la base de la caja se copia cada hora a otro dispositivo.
- **Conceptos:** [SQLite backup]
- **Claude / tú:** Claude escribe la copia cifrada. Tú conectas la USB y restauras una copia.
- **Pruebas:** copia válida durante escrituras y restauración.
- **Criterios:** cumple RNF-09 en la parte local.
- **Depende de:** E1-02 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Por qué no copiar el archivo a mano? (2) ¿Dónde va la copia? (3) ¿Qué pasa si se daña el disco?
- **Entrevista:** (1) ¿Cómo diseñas respaldos de clientes? (2) ¿Por qué probar la restauración?

### E1-36 · Instalador para Windows
- **Objetivo:** tu familia instala y actualiza la caja sin ayuda técnica.
- **Conceptos:** [electron-builder]
- **Claude / tú:** Claude configura instalador y actualización. Tú lo instalas en la PC de la tienda.
- **Pruebas:** instalar y actualizar en Windows 10, con migración de datos.
- **Criterios:** cumple RNF-11 y documenta la advertencia de SmartScreen.
- **Depende de:** E1-20, E1-14 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Por qué firmar un instalador? (2) ¿Qué pasa si falla una actualización? (3) ¿Cómo la reviertes?
- **Entrevista:** (1) ¿Cómo distribuyes actualizaciones de escritorio? (2) ¿Cómo haces una reversión segura?

### E1-37 · Piloto paralelo
- **Objetivo:** 1 a 2 semanas registrando en ambos sistemas.
- **Conceptos:** [Runbook]
- **Claude / tú:** Claude prepara el guion y la comparación. Tú y tu familia operan y anotan los fallos.
- **Pruebas:** cortes diarios comparados con Eleventa.
- **Criterios:** dos semanas sin ventas perdidas y diferencias explicadas.
- **Depende de:** E1-36, E1-29, E1-33, E1-34, E1-35, E1-24, E1-26, E1-27, E1-22, E1-09, E1-08 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Qué comparas cada día? (2) ¿Qué detiene el piloto? (3) ¿Cómo registras un fallo?
- **Entrevista:** (1) ¿Cómo lanzas un sistema crítico con riesgo bajo? (2) ¿Qué es un despliegue en paralelo?

### E1-38 · Salida de Eleventa
- **Objetivo:** la tienda opera solo con este sistema y tiene plan de regreso.
- **Conceptos:** [Postmortem]
- **Claude / tú:** Claude prepara la lista de salida. Tú decides la fecha con tu familia.
- **Pruebas:** ensayo de regreso a Eleventa y restauración.
- **Criterios:** datos finales importados, CSD activos y modo mentor retomado.
- **Depende de:** E1-37 · **Estimación:** 4 h
- **Autoevaluación:** (1) ¿Qué datos conservas de Eleventa? (2) ¿Cuándo vuelves atrás? (3) ¿Qué aprendiste del piloto?
- **Entrevista:** (1) Cuenta una migración sin interrumpir el negocio. (2) ¿Qué incluye un buen postmortem?

[Electron]: https://www.electronjs.org/docs/latest/
[Seguridad en Electron]: https://www.electronjs.org/docs/latest/tutorial/security
[Vite]: https://vite.dev/guide/
[SQLite]: https://www.sqlite.org/docs.html
[WAL]: https://www.sqlite.org/wal.html
[Interfaces en TypeScript]: https://www.typescriptlang.org/docs/handbook/2/objects.html
[Argon2]: https://www.rfc-editor.org/rfc/rfc9106
[Almacenamiento seguro]: https://www.electronjs.org/docs/latest/api/safe-storage
[BigInt]: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/BigInt
[multiplyExact]: https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/Math.html#multiplyExact(long,long)
[CFDI 4.0]: https://www.sat.gob.mx/
[Facturapi]: https://docs.facturapi.io/
[React]: https://react.dev/learn
[FTS5]: https://www.sqlite.org/fts5.html
[Patrón Strategy]: https://refactoring.guru/design-patterns/strategy
[Autorización en la caja]: https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html
[Máquina de estados]: https://refactoring.guru/design-patterns/state
[Transacciones en SQLite]: https://www.sqlite.org/lang_transaction.html
[Teclado en React]: https://react.dev/learn/responding-to-events
[PCI DSS]: https://www.pcisecuritystandards.org/standards/
[ESC/POS]: https://download4.epson.biz/sec_pubs/pos/reference_en/escpos/
[Comando de cajón]: https://download4.epson.biz/sec_pubs/pos/reference_en/escpos/esc_lp.html
[Transacción compensatoria]: https://learn.microsoft.com/en-us/azure/architecture/patterns/compensating-transaction
[Retroceso exponencial]: https://learn.microsoft.com/en-us/azure/architecture/patterns/retry
[Idempotencia]: https://www.rfc-editor.org/rfc/rfc9110#name-idempotent-methods
[UNIQUE en PostgreSQL]: https://www.postgresql.org/docs/16/ddl-constraints.html
[Paginación por cursor]: https://www.postgresql.org/docs/16/queries-limit.html
[Dead letter queue]: https://learn.microsoft.com/en-us/azure/service-bus-messaging/service-bus-dead-letter-queues
[Playwright]: https://playwright.dev/docs/intro
[Testcontainers]: https://java.testcontainers.org/
[DDD: agregados]: https://martinfowler.com/bliki/DDD_Aggregate.html
[Eventos en React]: https://react.dev/learn/responding-to-events
[Proyecciones]: https://learn.microsoft.com/en-us/azure/architecture/patterns/materialized-view
[Spring Mail]: https://docs.spring.io/spring-framework/reference/integration/email.html
[Libro inmutable]: https://martinfowler.com/eaaDev/AccountingEntry.html
[Control de acceso]: https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html
[Window functions]: https://www.postgresql.org/docs/16/tutorial-window.html
[Costo promedio ponderado]: https://www.ifrs.org/issued-standards/list-of-standards/ias-2-inventories/
[ETL]: https://docs.getdbt.com/terms/etl
[RestClient]: https://docs.spring.io/spring-framework/reference/integration/rest-clients.html
[Facturas en Facturapi]: https://docs.facturapi.io/docs/guides/invoices/ingreso/
[Referencia de Facturapi]: https://docs.facturapi.io/api/
[Cancelación CFDI]: https://docs.facturapi.io/api/
[Agregaciones SQL]: https://www.postgresql.org/docs/16/tutorial-agg.html
[Índices]: https://www.postgresql.org/docs/16/indexes.html
[SQLite backup]: https://www.sqlite.org/backup.html
[electron-builder]: https://www.electron.build/
[Runbook]: https://sre.google/workbook/canarying-releases/
[Postmortem]: https://sre.google/sre-book/postmortem-culture/

### E1-48 · Rediseño de la caja y herramientas del dueño
- **Objetivo:** la caja se ve actual y clara, y el dueño ajusta lo que antes pedía un programador: teclas, ticket e impresora; la cajera cobra un precio distinto solo en esa venta y cancela ventas sin perder rastro.
- **Conceptos:** [Tokens de diseño], [Atajos configurables], [Formato .xlsx], [ESC/POS]
- **Claude / tú:** Claude reescribe la hoja de estilos y escribe los ajustes, el historial de ventas, el precio por venta, el lector de Excel y el formulario de costo y margen. Tú pruebas la impresora, el lector y un Excel real de Eleventa en la tienda.
- **Pruebas:** Vitest para atajos, diseño del ticket, lector de Excel, columnas de importación, precio por venta con bitácora, cancelaciones y casillas numéricas; Playwright para el precio por venta, el precio del catálogo desde el panel y la guía de importación.
- **Criterios:** ADR 0061; sin dependencias nuevas; sin migración local; el ticket por defecto sale igual que antes; ninguna casilla de dinero acepta letras.
- **Depende de:** E1-39, E1-42, E1-43, E1-45 · **Estimación:** 10 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Cómo dejas que el usuario cambie atajos sin romper el lector de códigos? (2) ¿Por qué un precio por venta se audita en lugar de prohibirse?

### E1-49 · Bitácora de faltantes y letra del ticket
- **Objetivo:** la cajera anota en segundos lo que un cliente pidió y no hay, y el dueño ve qué se pide más, decide qué empezar a vender y lo descarga en PDF con gráficas; el ticket se imprime con la fuente y el tamaño de letra que el dueño elija.
- **Conceptos:** [Registro de eventos inmutable], [Llave normalizada], [SVG en PDF], [ESC/POS]
- **Claude / tú:** Claude escribe la tabla, el servicio, la pantalla, el PDF y los comandos de fuente y tamaño. Tú pruebas la fuente B y los tamaños en la impresora de la tienda.
- **Pruebas:** Vitest para agrupar por llave, periodos, semanas vacías, decisiones del dueño con auditoría, inmutabilidad, PDF escapado con tres gráficas, canales con permisos, la pantalla y el aviso «Anotar como faltante»; bytes ESC/POS de fuente y tamaño y letras por renglón.
- **Criterios:** ADR 0063; sin dependencias nuevas; el ticket por defecto sale con los mismos bytes; un diseño viejo se lee con fuente A y tamaño normal.
- **Depende de:** E1-48 · **Estimación:** 4 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué guardar cada vez que se pide en lugar de un contador? (2) ¿Cómo dibujas una gráfica en un PDF que se genera sin JavaScript?

### E1-50 · Proveedores en el producto, faltantes editables y búsqueda de ventas
- **Objetivo:** desde el panel del producto se ven todos sus proveedores y «Pedir más» lo agrega al pedido del proveedor; los faltantes se corrigen o se eliminan; el ticket lleva el nombre del negocio y la moneda que elija el dueño; «Resumen» encuentra una venta por ticket, nombre de producto o código.
- **Conceptos:** [Disparador por columna], [Escapar comodines de LIKE], [FTS5], [Compatibilidad de configuración guardada]
- **Claude / tú:** Claude escribe el canal «Pedir más», la migración, la búsqueda y las pantallas. Tú pruebas «Pedir más» y la moneda en la caja de la tienda.
- **Pruebas:** Vitest para agregar al borrador (nuevo, existente, ya incluido, lleno), editar notas sin tocar lo pedido, eliminar con auditoría y permiso del dueño, nombre y moneda del ticket dentro del ancho, búsqueda por folio, nombre, código y comodines; Playwright del panel con «Dar de baja».
- **Criterios:** ADR 0067; sin dependencias nuevas; el ticket por defecto sale con los mismos bytes; un diseño viejo se lee con nombre vacío y signo de pesos.
- **Depende de:** E1-49 · **Estimación:** 4 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué un disparador `BEFORE UPDATE OF` columnas y no quitar la protección completa? (2) ¿Qué pasa si no escapas `%` en una búsqueda con `LIKE`?

### E1-51 · Listas de precios de proveedores
- **Objetivo:** el dueño importa la lista de precios de cada proveedor desde Excel o CSV (incluido el CSV del catálogo en papel de E1-53), elige las columnas una sola vez y liga los artículos a sus productos.
- **Conceptos:** [Reemplazo atómico], [Mapeo de columnas], [FTS5 sin acentos], [Costo por unidad base]
- **Claude / tú:** Claude escribe la migración, el lector, el servicio, los canales y la pantalla. Tú importas la lista real de un proveedor y ligas lo que quede sin ligar.
- **Pruebas:** Vitest para costo por unidad base e IVA con enteros, encabezado bajo el título, renglones rechazados con su razón, reemplazo completo con auditoría, lista anterior intacta si el archivo no sirve, columnas e IVA recordados, CSV acordado, ligado por código, barras y a mano recordado, búsqueda sin acentos y canales solo para el dueño; Playwright de importar, ligar a mano y reimportar.
- **Criterios:** ADR 0068; sin dependencias nuevas; migración local 21.
- **Depende de:** E1-50 · **Estimación:** 4 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué reemplazar la lista completa en una transacción y no actualizar renglón por renglón? (2) ¿Por qué calcular el costo por unidad base en lugar de guardarlo?

### E1-52 · Comparador de proveedores y pedido con PDF
- **Objetivo:** el dueño escribe lo que busca y ve lo que cobra cada proveedor por unidad del producto, con el más barato en verde y el más caro en rojo; arma un carrito que se vuelve un borrador por proveedor y saca el PDF con el ahorro posible y dos gráficas. Cubre F2-15.
- **Conceptos:** [Comparar en la unidad base], [No confiar en los precios de la pantalla], [Agrupar en pedidos], [SVG en PDF]
- **Claude / tú:** Claude escribe la búsqueda, el carrito, la división en pedidos, el PDF y la pantalla. Tú comparas dos listas reales en la tienda y revisas el PDF impreso.
- **Pruebas:** Vitest para agrupar por producto, marcar solo cuando los precios difieren, diferencia en pesos y porcentaje, un borrador por proveedor con el costo por unidad base, carrito rechazado (vacío, artículo de otro producto, fracción de pieza), PIN del dueño para una cajera, PDF escapado con sus columnas, ahorro y dos gráficas, canales solo para el dueño, y la pantalla; Playwright de importar dos listas, comparar, cambiar de proveedor, sacar el PDF y crear el pedido.
- **Criterios:** ADR 0068; sin dependencias nuevas; caja 0.2.5.
- **Depende de:** E1-51 · **Estimación:** 4 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué el proceso principal recalcula los precios del carrito en lugar de usar los de la pantalla? (2) ¿Cómo comparas una caja de 12 contra una pieza suelta sin usar decimales?

### E1-53 · Catálogo de proveedor en papel leído con Claude
- **Objetivo:** el dueño fotografía las hojas de un catálogo impreso, revisa en el panel las filas que propone Claude (las dudosas en amarillo), aprueba, corrige o elimina cada una y descarga el CSV que importa la lista de precios del proveedor en la caja.
- **Conceptos:** [Salida estructurada], [Visión con un modelo de lenguaje], [Humano en el ciclo], [Fallar cerrado]
- **Claude / tú:** Claude escribe el endpoint del servicio de analítica, la pantalla de revisión y las pruebas. Tú pones la llave de la API y lees una hoja real de un proveedor.
- **Pruebas:** pytest del lector con un cliente falso (filas limpias y dudosas, negativa, respuesta cortada o rota), de la conversión de precios a enteros, del tamaño y tipo de la foto y del acceso solo para el dueño; Vitest de las filas, la aprobación y el CSV; Playwright del flujo de revisión y de que el encargado no entra.
- **Criterios:** ADR 0069; ninguna fila se guarda en el servidor; ningún precio pasa por `float`; ninguna fila llega al CSV sin aprobar.
- **Depende de:** F0-21, E1-51 · **Estimación:** 6 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué el modelo copia el precio como texto en lugar de devolver un número? (2) ¿Qué riesgos tiene aprobar en automático las filas que el modelo considera seguras?

### E1-54 · Fondo de caja al entrar y corte al salir
- **Objetivo:** al entrar sin caja abierta se pide el fondo de caja inicial; una cajera no vende sin él y el dueño puede «Solo administrar». Al cerrar la caja con la sesión abierta se pregunta si hacer el corte o salir dejándola abierta, y queda en la bitácora.
- **Conceptos:** [Guardia de cierre en el proceso principal], [Fallar abierto ante un cierre forzado], [Bitácora de auditoría]
- **Claude / tú:** Claude escribe el guardia, los diálogos y las pruebas. Tú pruebas en la tienda la entrada de una cajera y el cierre con Alt+F4.
- **Pruebas:** Vitest del guardia de cierre (sin caja, preguntar, salir sin corte, corte hecho, cancelar, pantalla congelada o caída, apagado de Windows), de la apertura con su línea en la bitácora y de la pantalla (cajera sin salida, «Solo administrar» sin cobro, turno ya abierto, diálogo de salida); Playwright de entrar → fondo → venta, de «Solo administrar» y de las dos salidas.
- **Criterios:** ADR 0070; un cierre forzado nunca se bloquea ni pierde datos; las ventas pendientes conservan su guardia.
- **Depende de:** E1-21, E1-23 · **Estimación:** 4 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué el cierre se decide en el proceso principal y no con `beforeunload` en la pantalla? (2) ¿Qué pasa si la pantalla se congela con la caja abierta y alguien cierra la ventana?

### E1-55 · Exportar el catálogo completo
- **Objetivo:** el dueño saca todo su catálogo, activos y dados de baja, en PDF, Excel o CSV: un renglón por producto con sus códigos, proveedores y su código, costo sin y con IVA, precio con IVA, existencia del libro, margen bruto y margen neto, y al final los totales y una leyenda.
- **Conceptos:** [Margen bruto y margen neto], [BOM de UTF-8], [Inyección de fórmulas en CSV], [Ceder el ciclo de eventos]
- **Claude / tú:** Claude escribe el lector, los tres formatos, el canal, la pantalla y las pruebas. Tú abres los tres archivos con el catálogo real de la tienda.
- **Pruebas:** Vitest del renglón (márgenes con enteros, sin costo, IVA, varios proveedores), del CSV (BOM y escapado), del contenido del `.xlsx`, del escapado del PDF, del canal solo para el dueño con bitácora y de 5,000 productos; Playwright que exporta un CSV desde la caja.
- **Criterios:** ADR 0071; ningún margen inventado sin costo; ningún `float` en dinero; 5,000 productos sin congelar la caja.
- **Depende de:** E1-44, E1-45, E1-47 · **Estimación:** 4 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué un CSV para Excel en Windows necesita BOM? (2) ¿Qué es la inyección de fórmulas en CSV y cómo se evita sin romper los números negativos?

### E1-56 · «Resumen» por grupos y estado de resultados
- **Objetivo:** el dueño lee «Resumen» por grupos con nombre (Ventas, Clientes y tickets, Rentabilidad, Devoluciones y cancelaciones, Formas de pago, Caja, Cuándo se vende) y ve en «Estado de resultados» si el negocio gana después del costo y de los gastos, antes de ISR y sin IVA, con vista general y detallada, por periodo y «Desde el inicio». En «Gastos» anota la renta, la luz o los sueldos; lo pagado de la caja sale también en el corte, una sola vez.
- **Conceptos:** [Estado de resultados], [Utilidad bruta, de operación y neta], [El IVA no es ingreso], [Registro inmutable con anulación], [Una transacción para dos registros]
- **Claude / tú:** Claude escribe la migración, el libro de gastos, el cálculo, las pestañas, la exportación y las pruebas. Tú anotas los gastos reales de un mes y comparas el resultado con lo que sabes del negocio.
- **Pruebas:** Vitest del cálculo en centavos (periodo sin ventas, devoluciones, productos sin costo marcados, pérdida, porcentajes, tasas de IVA, «Otros productos»), del libro de gastos (alta, validaciones, PIN del dueño, de la caja una sola vez en el corte y en el estado, anulación con la caja abierta y cerrada, disparadores, lista de conceptos), de la exportación a Excel y PDF, y de las pantallas; Playwright de abrir el estado de resultados y contar un gasto.
- **Criterios:** ADR 0072; dinero solo en enteros; un gasto pagado de la caja nunca se resta dos veces; un retiro que no es gasto nunca entra al estado de resultados; solo el dueño o una cajera con su PIN.
- **Depende de:** E1-45, E1-50 · **Estimación:** 6 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué el IVA cobrado no es ingreso y dónde se muestra? (2) ¿Cómo evitas contar dos veces un gasto que también es un movimiento de caja?

### E1-57 · Reporte ilustrado del negocio en PDF
- **Objetivo:** el dueño guarda desde el tablero (F11, F5) un solo PDF del periodo con portada, cifras clave contra el periodo anterior, estado de resultados en cascada, ventas por día, hora y forma de pago, productos y costos, gastos, caja y cortes por cajero, inventario, devoluciones y proveedores, cada gráfica con una frase de «qué significa».
- **Conceptos:** [SVG en línea], [Gráfica de cascada], [Puntos base], [Residuo mayor], [Política de seguridad de contenido]
- **Claude / tú:** Claude escribe el lector, las gráficas, las frases, el HTML, el exportador, la tecla y las pruebas. Tú sacas el reporte de un mes real y lo lees como lo leería el dueño.
- **Pruebas:** Vitest de la escala entera, las participaciones, el escapado, los ceros y la pérdida en las gráficas; del lector de cortes y pedidos; del reporte de un periodo vacío y de uno con devoluciones, producto sin costo, gasto de la caja y corte descuadrado; del permiso con bitácora, la cancelación, el canal y la pantalla; Playwright que guarda el PDF después de una venta.
- **Criterios:** ADR 0073; dinero solo en enteros y porcentajes en puntos base; sin red ni librerías; solo el dueño o una cajera con su PIN, contado una vez.
- **Depende de:** E1-56 · **Estimación:** 5 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué dibujar las gráficas como SVG escrito a mano y no con una librería? (2) ¿Cómo garantizas que los porcentajes de una dona sumen exactamente 100 %?

### E1-58 · Modificar y eliminar el proveedor de un producto
- **Objetivo:** desde el panel del producto, junto al «Pedir más» verde, un «Modificar» amarillo cambia en el mismo renglón el proveedor (a otro activo que no lo venda), sus códigos y su costo de lista, y un «Eliminar» rojo quita al proveedor después de confirmar, avisando si el producto está en un borrador de ese proveedor y ofreciendo dejarlo ahí.
- **Conceptos:** [Una transacción para dos registros], [Edición en línea], [Instantánea en el documento], [Confirmación de acciones destructivas]
- **Claude / tú:** Claude escribe las dos operaciones, el puente, los botones, el formulario, la confirmación y las pruebas. Tú cambias el proveedor de un producto real y quitas otro que esté en un borrador.
- **Pruebas:** Vitest del servicio (mover códigos y costo en una transacción, cambiar solo código y costo, rechazos, quitar con bitácora, borradores intactos o sin la línea renumerados, pedidos enviados intactos, PIN de la cajera) y de la pantalla (botón amarillo y rojo, formulario en línea, confirmación con y sin borrador); Playwright del panel que modifica y elimina.
- **Criterios:** ADR 0074; costos en millonésimas enteras; un pedido enviado nunca cambia; quitar del borrador solo si el dueño lo pide; dueño o cajera con su PIN, con bitácora.
- **Depende de:** E1-50 · **Estimación:** 3 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué mover los códigos a otro proveedor en una sola transacción y no como «eliminar y agregar»? (2) ¿Por qué un pedido guarda una copia del código y del costo en lugar de leerlos del proveedor?
### E1-59 · Preguntar si imprimir el ticket después de cada venta
- **Objetivo:** después de cobrar, la caja pregunta «¿Imprimir ticket?» con el cambio a la vista: Enter imprime, Esc o N no. El dueño elige en el diseño del ticket «Preguntar siempre» (de fábrica), «Imprimir siempre» o «Nunca imprimir». Una venta sin ticket se imprime después desde «Reimprimir» o desde «Ventas», donde lleva la etiqueta «Sin ticket».
- **Conceptos:** [Registro inmutable y hechos aparte], [Valor de fábrica al leer configuración vieja], [Doble envío con la misma tecla]
- **Claude / tú:** Claude escribe la preferencia, el cobro sin impresión, la bitácora de impresión, el diálogo, la lista de ventas y las pruebas. Tú cobras ventas de prueba en la tienda contestando las dos opciones y revisas que el papel salga cuando debe.
- **Pruebas:** Vitest del cobro (no imprime hasta la respuesta, imprime con el cambio y todas las copias al decir que sí, «Imprimir siempre» y «Nunca imprimir», falla de impresora, venta inexistente), de la preferencia (de fábrica, diseño viejo leído como «Preguntar siempre», valores permitidos), de la lista de ventas («Sin ticket» hasta imprimir), de la reimpresión de una venta sin ticket, del diálogo (foco, Enter, Esc, N, cambio a la vista, aviso de impresora) y de «Ventas» y «Ajustes»; Playwright del cobro con la pregunta y de F8 sobre una venta sin ticket.
- **Criterios:** ADR 0075; la venta se guarda antes de la pregunta y nunca cambia; el ticket de la respuesta lleva el cambio y uno impreso después no lo inventa; sin migración.
- **Depende de:** E1-48, E1-50 · **Estimación:** 3 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Dónde guardas que una venta salió sin ticket si la venta es inmutable? (2) ¿Cómo evitas que un Enter repetido imprima dos tickets?


### E1-60 · Capturar las ventas de un día atrasado
- **Objetivo:** al entrar, la cajera elige «Día de captura»; con la autorización de un dueño captura las ventas que no alcanzó a registrar en un día reciente, y cada venta cuenta en ese día (resumen, estado de resultados, más vendidos, inventario) con su propio fondo y corte, sin mezclarse con la caja de hoy.
- **Conceptos:** [Fecha de negocio contra fecha de registro], [Corte suplementario], [Campo opcional en un contrato], [Índice de expresión], [Fecha de emisión del CFDI]
- **Claude / tú:** Claude escribe la migración, la regla de entrada, la sesión de caja por día, el día en la venta, el inventario y los reportes, el ticket, el contrato, el núcleo y las pruebas. Tú pruebas en la tienda capturar las ventas de ayer y cuadrar el corte suplementario.
- **Pruebas:** Vitest de la ventana de días, del PIN del dueño y del rechazo, de la sesión aparte con su corte y su bitácora, del día en la venta, el inventario y el evento, de los reportes, el estado de resultados y el reporte diario, del ticket y de la pantalla (selector y franja); Java de `businessDate` guardado, del respaldo al día local, de la cuarentena y de la idempotencia; Playwright de entrar a ayer y ver la venta en el resumen de ayer.
- **Criterios:** ADR 0076; la venta conserva el momento real; nada se edita; campo opcional sin cambiar `schemaVersion`; la caja vende en efectivo sin internet.
- **Depende de:** E1-54, E1-56 · **Estimación:** 6 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué guardar dos fechas en una venta en lugar de corregir la que tiene? (2) ¿Cómo agregas un campo a un contrato de sincronización sin romper a los clientes que ya existen?

### E1-61 · Retomar la caja sin corte de un día atrasado
- **Objetivo:** cuando la cajera o el dueño no alcanzaron a registrar todas las ventas de un día y salieron sin corte, al entrar eligen ese día en «Día de captura» y **retoman esa misma caja** (mismo id, mismo fondo, sin sesión nueva), agregan las ventas que faltaron en ese día y hacen su corte. Un día ya cortado no abre nada en silencio: ofrece una captura suplementaria ligada a su corte, con el corte corregido del día. La caja de hoy nunca se mezcla.
- **Conceptos:** [Día de la sesión contra día de la venta], [Reanudar en lugar de duplicar], [Corrección por adición (append-only)], [Disparador que completa un valor por defecto], [Índice único parcial]
- **Claude / tú:** Claude escribe la migración local 25 (`session_day`, `amends_cut_id`, índice y disparadores), la lista de días con su estado, la reanudación en la entrada, el día de la venta, el corte corregido, la pantalla y las pruebas. Tú pruebas en la tienda salir sin corte, retomar ese día al siguiente y cuadrar el corte.
- **Pruebas:** Vitest de la lista de días (caja sin corte, días cortados, cajas viejas fuera de la ventana), de retomar (mismo id y fondo, sin sesión nueva, día de la venta, vendedor y bitácora), del corte de la sesión retomada, del día cortado (rechazo sin la marca, captura suplementaria ligada al corte, corte original intacto y corte corregido), de una sesión a la vez, de la migración de las sesiones abiertas y de la pantalla de entrada; Playwright de salir sin corte, entrar a ayer, agregar una venta y cortar.
- **Criterios:** ADR 0078, que reemplaza parte de la 0076; nada se edita ni se borra; la regla del PIN del dueño de E1-60 sigue; la caja vende en efectivo sin internet.
- **Depende de:** E1-54, E1-60 · **Estimación:** 5 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué guardar el día de una sesión en una columna en lugar de calcularlo en cada consulta? (2) ¿Cómo corriges un registro inmutable, como un corte de caja, sin editarlo?

### E1-64 · Vender por importe lo que se pesa o se mide
- **Objetivo:** cuando el cliente pide «$10 de estopa», la cajera escribe el importe y la caja muestra los kilos (o metros, o litros) que alcanzan y lo que se cobra, sin pasarse de lo pedido; F3 cambia entre cantidad e importe y la caja recuerda el modo de cada producto.
- **Conceptos:** [Redondeo hacia abajo con tope], [Inversa de una función con redondeo], [Casos de contrato compartidos], [Preferencia local contra dato del negocio]
- **Claude / tú:** Claude escribe la regla en TypeScript y Java, los casos compartidos, el diálogo con los dos modos y las pruebas. Tú vendes $10 de estopa y $20 de alambre en la tienda y revisas que la cantidad cuadre con la báscula.
- **Pruebas:** casos de contrato (ejemplo de la estopa, metros, litros, precio especial, precio único, piezas, rechazos) en Vitest y en Java; Vitest de la lectura del importe, los mensajes, que nunca cobre de más, la memoria del modo y el diálogo con F3; Playwright de vender $10 de clavo y revisar 0.222 kg y $9.99.
- **Criterios:** ADR 0086; nunca se cobra más de lo pedido; la línea sigue siendo cantidad × precio; respeta el precio especial de la línea; rechaza cero, negativos y lo que no alcanza 0.001 de la unidad con un mensaje claro; dinero en enteros.
- **Depende de:** E1-08, E1-48 · **Estimación:** 3 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Cómo inviertes `redondeo_mitad_arriba(p × q / 100000)` para hallar la q más grande que no pasa un importe? (2) ¿Por qué guardar la cantidad y no el importe que pidió el cliente?

### E1-66 · Vincular un producto nuevo con la lista del proveedor que tiene su código
- **Objetivo:** al dar de alta un producto (desde la venta o con F5), si su código de barras o interno está en una lista de proveedor ya importada, la caja avisa «Este código pertenece a «…» del catálogo de … (lista del …), costo $X con IVA. ¿Vincularlo?» con «Sí» y «No»; «Sí» llena el costo y deja el producto ligado a ese proveedor con su código; con varias listas, el dueño elige una o ninguna.
- **Conceptos:** [Búsqueda por código entre catálogos], [Una sola transacción para el alta y el vínculo], [Volver a validar en el servidor lo que ofreció la pantalla], [Costo por unidad base con enteros], [No pisar lo que tecleó la persona]
- **Claude / tú:** Claude escribe la migración local 29 (código de barras de la lista e índices), la búsqueda, el vínculo dentro del alta, la alerta, el ADR y las pruebas. Tú das de alta en la tienda un producto que venga en una lista real y revisas proveedor y costo.
- **Pruebas:** Vitest de la búsqueda (código de barras, código del proveedor sin mayúsculas, varios proveedores, proveedor inactivo, artículo de un producto a la venta, artículo de un producto dado de baja cuyo código quedó libre), del vínculo (artículo, código del proveedor con costo por pieza, bitácora, la lista siguiente lo vuelve a ligar, `catalog_item_gone` sin escribir nada), del canal solo para el dueño, del costo con IVA y de la alerta (Sí, No, elegir entre varias); Playwright de importar una lista con IVA, escanear un código que no existe, contestar «Sí» y ver costo y proveedor, y contestar «No» con otro código.
- **Criterios:** ADR 0088; dinero en enteros; nada se escribe hasta guardar y todo en una transacción; solo el dueño ve los costos de las listas; nunca se reemplaza un nombre tecleado.
- **Depende de:** E1-42, E1-51, E1-62 · **Estimación:** 3 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué volver a leer el artículo en el servicio si la pantalla ya lo encontró? (2) ¿Qué ganas al escribir el producto y su vínculo en la misma transacción en lugar de en dos llamadas?

### E1-67 · Avisos compactos y menú principal ordenado
- **Objetivo:** los avisos de la caja (captura atrasada, «Solo administrar», caja sin abrir, retiro sugerido, corte antes de cerrar) dejan de ocupar media pantalla: cada uno es una línea delgada con ícono, «ver más», su botón y, si no es crítico, una «×»; la barra superior queda en una fila a 1366 y 1920 px con menús agrupados (Venta, Clientes, Inventario, Caja, Dueño, Salir), cada opción con su tecla.
- **Conceptos:** [Filas de CSS Grid y la fila elástica `1fr`], [Un componente para todos los avisos], [Patrón de botón de menú (menu button) accesible], [Navegación con flechas y Esc], [Foco que vuelve a la caja de búsqueda], [Agrupar por tarea y no por orden de llegada]
- **Claude / tú:** Claude escribe el componente de aviso, los menús, las teclas nuevas, las pruebas, las capturas y el ADR. Tú revisas en la PC de la tienda que la barra quepa en una fila y que los avisos ya no empujen la venta.
- **Pruebas:** Vitest de la agrupación (todo para el dueño, botón directo con una sola opción, sin teclas repetidas), del teclado del menú (↓, ↑, Inicio, Fin, ← →, Esc, clic fuera), del aviso (ver más, cerrar, crítico sin cerrar, acción con tecla) y de la caja (Mayús F5 abre Clientes, Esc devuelve el foco, las teclas de venta no corren con el menú abierto, el retiro se cierra y la captura atrasada no); Playwright a 1366×768 y 1920×1080 con capturas.
- **Criterios:** ADR 0098; ningún aviso pasa de una línea salvo con «ver más»; los estados críticos no se pueden cerrar; todas las teclas de antes siguen iguales; tema claro y oscuro.
- **Depende de:** E1-48, E1-54, E1-60 · **Estimación:** 3 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué un aviso de una línea ocupaba media pantalla en una cuadrícula `auto 1fr auto`? (2) ¿Qué debe pasar con el foco cuando un menú se cierra con Esc en una pantalla que vive del lector de código?

### E1-63 · Productos equivalentes entre catálogos de proveedores
- **Objetivo:** el dueño compara el precio de un mismo producto aunque cada proveedor lo escriba distinto y con otro código («BROCAS HSS 1/4"» y «Broca de alta velocidad 6.35 mm»): la caja propone grupos equivalentes sin internet, la IA ayuda si hay conexión, el dueño aprueba cada uno y el comparador los muestra juntos; el lector de catálogos en papel acepta también PDF escaneados.
- **Conceptos:** [Normalización de texto], [Diccionario de sinónimos], [Extracción de atributos], [IDF y coeficiente de Dice], [Bloqueo para no comparar todo contra todo], [Union-find], [Decisiones de solo agregar], [Humano en el ciclo]
- **Claude / tú:** Claude escribe las reglas, la migración, el servicio, la pantalla, el comparador, el endpoint de analítica, el PDF y las pruebas. Tú importas dos listas reales, revisas las propuestas y anotas cuáles salieron mal.
- **Pruebas:** Vitest de la normalización, el singular, los sinónimos, las medidas (1/4" = 6.35 mm, 1/4" ≠ 6 mm, 1/4 ≠ 3/8), los conflictos (HSS contra cobalto, madera contra concreto, phillips contra plano), el puntaje, los grupos, los rechazos y los sinónimos del dueño; del servicio (aprobación inmutable, memoria al reimportar, piezas desde la descripción, veto de la IA, nada de costos ni nombres en lo que se envía) y de la pantalla; pytest del endpoint con Claude simulado, de la llave de dispositivo y del PDF (hojas de más, firma falsa); Playwright de aprobar una propuesta y verla en «Comparar precios», y de subir un PDF en el panel.
- **Criterios:** ADR 0079; funciona sin internet; nada se edita ni se borra; la IA nunca recibe costos ni nombres de proveedores y nunca aprueba sola; dinero en enteros.
- **Depende de:** E1-52, E1-53 · **Estimación:** 8 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Cómo evitas comparar cada artículo contra todos los demás en una lista de 20,000? (2) ¿Por qué guardar la decisión del dueño con el código del proveedor y no con el id del renglón?

### E1-62 · Productos dados de baja liberan su nombre y sus códigos
- **Objetivo:** al dar de baja un producto, sus códigos quedan libres para un producto nuevo (y el nombre también se puede repetir); una pantalla «Productos dados de baja» lista todo lo dado de baja con fecha, quién, último precio y costo, existencia y códigos liberados, y reactiva sin quitarle un código a otro producto.
- **Conceptos:** [Historial de solo agregar], [Unicidad solo entre activos], [Conflicto al reactivar], [Rellenar datos en una migración], [RLS durante una migración]
- **Claude / tú:** Claude escribe las migraciones (caja 27 y núcleo V19), la liberación y recuperación de códigos, la búsqueda por historial, el diálogo de reactivar, la pantalla, el núcleo y las pruebas. Tú das de baja un producto real con ventas, creas otro con su código y reactivas el viejo desde la lista.
- **Pruebas:** Vitest de liberar códigos con bitácora y operación, reusar código y nombre, buscar en el panel por un código liberado, reactivar con códigos libres, conflicto de código y de nombre, PIN de la cajera, lista con sus datos, migración de lo ya dado de baja y historial inmutable, y búsqueda de ventas por un código liberado; Vitest de la pantalla y del diálogo; Java de liberar al inactivar y al borrar, no robar al reactivar, marcar recuperado e historial inmutable; Playwright de dar de baja, crear otro con el mismo código y nombre, y reactivar desde la lista.
- **Criterios:** ADR 0084; nada se borra (historial de solo agregar); un código nunca se le quita a otro producto; contrato sin cambios; dueño o cajera con su PIN, con bitácora.
- **Depende de:** E1-43 · **Estimación:** 4 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué mover los códigos a un historial en lugar de usar un índice único parcial «solo activos»? (2) ¿Cómo evitas que reactivar un producto le quite en silencio un código a otro?

### E1-65 · Comparador de proveedores con IVA y más gráfico
- **Objetivo:** en «Comparar precios» el dueño ve cada costo con IVA (y debajo sin IVA) a la tasa de cada producto, sabe si cada lista venía con o sin IVA, y lee la comparación de un vistazo: resumen con ahorro posible y mejor proveedor, una barra por proveedor con el más barato en verde, diferencias contra el más barato y contra su costo de hoy, margen a su precio de venta y listas viejas marcadas; el carrito y el PDF también van con IVA.
- **Conceptos:** [IVA incluido contra IVA agregado], [Redondeo con enteros], [Base de un dato guardada junto al dato], [Rellenar datos en una migración], [Gráfica de barras horizontales accesible], [El color nunca va solo]
- **Claude / tú:** Claude escribe la migración local 28, la conversión de IVA, el resumen, los filtros, la tarjeta con barras, el carrito y el PDF con IVA, y las pruebas. Tú comparas en la tienda un producto con dos listas reales (una con IVA y otra sin IVA) contra la factura del proveedor.
- **Pruebas:** Vitest de la conversión en los dos sentidos (16 %, 8 %, 0 % y exento, con y sin IVA, redondeo y montos grandes), del porcentaje con signo, del ahorro, del resumen, del orden y los filtros, de las listas viejas, de la migración y del servicio (tasa del producto, costo de hoy y margen, carrito y PDF con IVA); de la pantalla (con y sin IVA, el más barato, resumen, filtros y carrito); Playwright de importar una lista con IVA y otra sin IVA, ver con y sin IVA y el más barato en el comparador, y el carrito con IVA.
- **Criterios:** ADR 0087; dinero en enteros; los pedidos guardan el costo sin IVA; accesible con teclado y sin depender del color.
- **Depende de:** E1-52, E1-63 · **Estimación:** 5 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué guardar si una lista venía con IVA en lugar de solo el costo ya convertido? (2) ¿Cómo comparas precios con IVA de productos con tasas distintas sin usar números de punto flotante?

### E1-68 · «Resumen» resta las ventas canceladas y lista las ventas del día con su ticket
- **Objetivo:** al cancelar una venta cobrada, su monto deja de contar en todo «Resumen» (F11): ventas, tickets, promedio, más vendidos, formas de pago, cajeros, horas, margen, estado de resultados y exportaciones; y la pestaña «Ventas del día» muestra cada venta del día (o de la caja abierta) con su ticket, cajero, cliente, forma de pago, artículos, total y estado, con totales por forma de pago que cuadran con el corte.
- **Conceptos:** [Una regla en un solo lugar], [Subconsulta correlacionada], [Periodo cerrado contra periodo abierto], [Conciliación con el corte], [Filtros del lado del cliente]
- **Claude / tú:** Claude escribe la regla compartida en SQL, la arregla en el resumen, el estado de resultados y el reporte diario, el servicio y la pestaña «Ventas del día» con acciones y exportación, y las pruebas. Tú cancelas una venta en la tienda y revisas que F11 la reste y que «Ventas del día» cuadre con tu corte.
- **Pruebas:** Vitest que reproduce el error (resumen, turno, estado de resultados, reporte diario, cancelación en otro día, devolución parcial), de la lista (canceladas marcadas, totales por forma de pago, crédito, día atrasado, permisos) y de que el neto de la caja abierta es igual a lo esperado del corte; de la pantalla (lista, filtros, detalle, reimprimir, cancelar y devolver, F3); Playwright de vender dos, cancelar una y ver en F11 el monto de una y las dos ventas con la cancelada marcada.
- **Criterios:** ADR 0100; sin migración local ni cambios de contrato; dinero en enteros; la venta cancelada nunca se borra y sigue a la vista.
- **Depende de:** E1-48, E1-50, E1-56 · **Estimación:** 5 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué una venta cancelada al día siguiente sigue contando en el día en que se cobró? (2) ¿Cómo garantizas que el resumen, el estado de resultados y la lista del día cuenten lo mismo?

### E1-69 · Ticket del corte de caja con todos sus datos
- **Objetivo:** al hacer el corte la caja imprime en la impresora de tickets, con el diseño del dueño, un ticket con el conteo billete por billete, el efectivo por origen (fondo, ventas, abonos, apartados, entradas, retiros, proveedores, gastos y devoluciones), esperado, contado y sobrante o faltante, tarjeta y transferencias, ventas por forma de pago, ventas brutas y netas con y sin IVA, devoluciones y cancelaciones, cambios de precio, indicadores, más vendidos, costo, utilidad y margen, y renglones para firmar; también se reimprime desde «Cortes anteriores» y se ve o se guarda en PDF sin impresora.
- **Conceptos:** [Una sola fuente de cifras], [Alcance de una consulta reutilizable], [Vista según el rol en el servidor], [Reimpresión desde la bitácora], [Diseño de texto a ancho fijo], [Pruebas de instantánea]
- **Claude / tú:** Claude escribe el lector de cifras, el diseño del ticket, el ajuste, los canales, la pantalla, el ADR y las pruebas. Tú haces un corte real en la tienda, revisas el papel contra el conteo y el F11 y firmas.
- **Pruebas:** Vitest de las cifras (efectivo por origen que suma el esperado, igual que el F11, devoluciones, venta cancelada completa, sin cobrar, abandonada, cambio de precio, «Varios», crédito, apartados, proveedores, gastos, costo y utilidad, corte suplementario con el día completo), del diseño a 58 y 80 mm (instantáneas) y de que ningún renglón pase el ancho con cualquier papel, fuente y tamaño, de los bytes ESC/POS, del ajuste, de los canales (reimpresión, sin impresora, falla, PDF, cajera sin costo) y de la pantalla (imprimir siempre, preguntar, nunca, F4, F8, F9 y Ajustes); Playwright de un corte con billetes y monedas, la vista previa y la lista de cortes.
- **Criterios:** ADR 0099; dinero en enteros; las cifras salen de las mismas consultas que el corte y el F11; la cajera no ve costo ni utilidad salvo permiso del dueño; sin migración.
- **Depende de:** E1-23, E1-56, E1-59 · **Estimación:** 4 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Cómo garantizas que el ticket del corte y el reporte del día nunca den cifras distintas? (2) ¿Por qué decidir en el proceso principal, y no en la pantalla, si una cajera ve la utilidad?

### E1-72 · Varias piezas al agregar un producto
- **Objetivo:** al agregar un producto (escaneado, por código o por nombre) la cajera da la cantidad de una vez: `12*` y el escaneo agrega 12; `*` con la caja vacía o `Mayús F3` cambian la cantidad de la línea; el escaneo repetido sigue sumando uno.
- **Conceptos:** [Modificador de un solo uso], [Validar con el contexto que llega después], [Referencia contra estado en React], [Reutilizar un diálogo con propiedades opcionales]
- **Claude / tú:** Claude escribe el multiplicador, la acción del reductor, la tecla nueva, el diálogo de la línea, el ADR y las pruebas. Tú vendes en la tienda 12 pijas con `12*` y el lector, y cambias la cantidad de una línea con `*`.
- **Pruebas:** Vitest de la lectura del multiplicador (decimales, cero, máximo, texto que no es número), de piezas enteras y lo medido con confirmación, del formato «× 12», del reductor (`set-quantity`, nunca cero) y de la pantalla (`12*` y escaneo, suma a la línea existente, 2.5 m sin diálogo, media pieza rechazada, Esc, `*` en un nombre, `*` y `Mayús F3` en la línea); Playwright de `12*` y escanear el martillo.
- **Criterios:** ADR 0102; cantidades en milésimas; piezas enteras; los diálogos de E1-08 y E1-64 siguen igual; sin migración ni contrato.
- **Depende de:** E1-08, E1-64 · **Estimación:** 2 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué validar el multiplicador al llegar el producto y no al oprimir `*`? (2) ¿Qué problema evita guardar el multiplicador en un `useRef` además de en el estado?

### E1-70 · Revisión del día de pedido y mínimo en el panel del producto
- **Objetivo:** el dueño elige uno o varios días de la semana (y, si quiere, días de un proveedor) y a quién y cuándo se le pregunta; ese día la caja ofrece, sin interrumpir la venta, revisar uno por uno los productos en su mínimo o agotados, con «Sí, pedir» que los agrega al borrador del proveedor y «No pedir»; y en el panel F10 se escribe el mínimo de piezas que cuenta como faltante.
- **Conceptos:** [Un solo concepto de dominio], [Estado de trabajo reanudable], [Día local del negocio contra UTC], [Notificación que no interrumpe], [Idempotencia al volver a contestar], [Reloj inyectable en pruebas]
- **Claude / tú:** Claude escribe el horario, la lista de candidatos, las respuestas por día, el aviso, la pantalla de revisión, el campo de F10, el ADR y las pruebas. Tú eliges el lunes, pones mínimos a lo que más se acaba y el lunes contestas la revisión y envías los borradores.
- **Pruebas:** Vitest del horario (días, zona horaria del negocio, una vez por día, días de un proveedor, permisos), de los candidatos (bajo mínimo, agotado que se vende, sugerido hasta el máximo o el último pedido, costo con IVA, faltantes recientes), de las respuestas (Sí al borrador, cambiar cantidad o proveedor, No lo quita, PIN de la cajera, cambio de día, resumen) y de las pantallas; Playwright que pone el mínimo en F10, elige el lunes, finge un lunes, contesta Sí y No y encuentra el borrador.
- **Criterios:** ADR 0104; reutiliza el mínimo y el máximo de F2-12/F2-16; cantidades en milésimas en la unidad del producto; migración local 37; sin contrato ni núcleo nuevos.
- **Depende de:** E1-44, E1-49, E1-50, F2-12, F2-16 · **Estimación:** 5 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué el día de la revisión lo decide el proceso principal con la zona del negocio y no la pantalla con la hora de la computadora? (2) ¿Cómo haces que contestar dos veces el mismo producto no lo duplique en el pedido?

### E1-73 · Costos con IVA en «Resumen» (F11)
- **Objetivo:** cada costo de «Resumen» (costo de lo vendido, utilidad, costo unitario de «Más vendidos», valor del inventario, exportaciones, reporte ilustrado y ticket del corte) aparece con el IVA de cada producto como cifra principal y sin IVA debajo, y el margen compara con IVA contra con IVA.
- **Conceptos:** [Cálculo en enteros con escala], [Redondear una sola vez], [Comparar lo mismo con lo mismo], [Cifra principal y secundaria], [Contabilidad sin IVA]
- **Claude / tú:** Claude escribe el cálculo, los campos con IVA del tablero, el estado de resultados, las exportaciones, el reporte ilustrado y el ticket del corte, el ADR y las pruebas. Tú abres F11 en la tienda y comparas el costo con IVA de un producto contra su factura.
- **Pruebas:** Vitest del cálculo (16 %, 8 %, exento, redondeo, números grandes), del servicio con SQLite (costo, utilidad y margen con IVA, tasas mezcladas, inventario, estado de resultados, cajera sin costo), de las pantallas y exportaciones, e instantáneas del ticket del corte.
- **Criterios:** ADR 0103; dinero en enteros; el costo guardado sigue sin IVA; sin migración ni contrato nuevo.
- **Depende de:** E1-56, E1-68, E1-69 · **Estimación:** 3 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué el margen debe comparar precio con IVA contra costo con IVA, o los dos sin IVA, y nunca mezclados? (2) ¿Por qué el estado de resultados se queda sin IVA aunque el resto de la pantalla lo muestre?

### E1-71 · Venta por paquete, caja o bolsa
- **Objetivo:** en el panel del producto (F10) el dueño agrega presentaciones (nombre, unidades, código y precio propios opcionales); al agregar el producto la cajera elige «Pieza» o «Paquete de 100», y el código del paquete lo agrega directo. La línea dice «1 paquete de 100 (100 pza)» y el inventario baja en piezas.
- **Conceptos:** [Unidad base y presentación], [Repartir un precio con redondeo], [Casos de contrato compartidos entre lenguajes], [Datos copiados al momento de la venta], [Ignorar una ráfaga del lector]
- **Claude / tú:** Claude escribe la regla de precio en TypeScript y Java con sus casos, la migración local 38, el servicio y el panel de presentaciones, el selector en la venta, el ticket, el ADR y las pruebas. Tú creas en la tienda un «Paquete de 100» de pijas, lo vendes por su código y revisas la existencia y el ticket.
- **Pruebas:** casos de contrato de `package-price.json` en Vitest y JUnit; Vitest del servicio con SQLite (guardar, código repetido, PIN, bitácora, vender un paquete baja 100 piezas, venta pasada intacta), del reductor (paquetes enteros, `+` por paquete) y de la pantalla (selector, código del paquete, `3*`, F7); Playwright de crear el paquete en F10, venderlo y revisar `sale_line` y el inventario.
- **Criterios:** ADR 0106; dinero en enteros; inventario en la unidad base; sin cambio en el contrato de sincronización; kits de productos distintos fuera de alcance.
- **Depende de:** E1-43, E1-72, F2-06 · **Estimación:** 8 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué guardar la línea en piezas y no en paquetes? (2) ¿Qué pasa con el redondeo cuando un paquete de 3 cuesta $49.99, y cómo lo pruebas igual en dos lenguajes?
### E1-74 · Mover una venta a otro día y neto negativo de una captura atrasada
- **Objetivo:** corregir que una venta cancelada dentro de una captura atrasada dejara el neto negativo en el día de hoy, y permitir mover desde «Ventas» una venta cobrada en el día equivocado a hoy o a un día de la ventana de captura, sin editar la venta ni ningún corte.
- **Conceptos:** [Día de negocio contra momento real], [Registro de solo agregar], [El último movimiento gana], [Índice derivado por trigger], [Subconsulta correlacionada contra no correlacionada], [Idempotencia por id]
- **Claude / tú:** Claude reproduce el error con una prueba, corrige las consultas, escribe el movimiento (tabla, servicio, puente, pantalla, contrato, núcleo con RLS), el ADR y las pruebas. Tú mueves en la tienda una venta de ayer a hoy y comparas F11 y el corte de los dos días.
- **Pruebas:** Vitest del caso real (hoy limpio, ayer con la venta cancelada, estado de resultados), del movimiento (días ofrecidos y cortados, devoluciones, F11, «Ventas del día», estado de resultados, efectivo sin cambio, día cortado, rechazos, PIN, bitácora y bandeja de sincronización), del puente y de la pantalla; JUnit con Testcontainers del registrador; Playwright de ayer a hoy con F11 de ambos días.
- **Criterios:** ADR 0107; la regla de E1-68 sigue; ninguna venta ni corte se edita; el efectivo esperado no cambia; `sale.day_moved` idempotente con `tenant_id` y RLS en el núcleo.
- **Depende de:** E1-60, E1-61, E1-68 · **Estimación:** 5 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué el dinero de una venta movida se queda en el corte que la cobró? (2) ¿Por qué una subconsulta `IN` no correlacionada es más barata que buscar el último movimiento en cada fila?

### E1-75 · Venta por kilo o por pieza
- **Objetivo:** que un producto que el proveedor vende por kilo, como los clavos de concreto o de madera, se cobre en el mostrador por kilo o por pieza sin duplicar el catálogo ni la existencia.
- **Conceptos:** [Unidad base contra presentación], [Calibración por muestreo], [Redondeo a la mitad hacia arriba], [Error de redondeo acumulado], [Derivar en lugar de guardar]
- **Claude / tú:** Claude escribe la regla de la pieza, la calibración en F10, el diálogo para contar piezas, el ticket, el ADR y las pruebas. Tú calibras un clavo real en la báscula y vendes y devuelves piezas en la tienda.
- **Pruebas:** Vitest de la regla y la calibración, del ticket, del servicio (venta, existencia, devolución, parte de pieza rechazada) y de la pantalla (kilo, pieza contada y `25*`); Playwright de calibrar, vender 25 piezas y revisar la base.
- **Criterios:** ADR 0109; la línea sigue en kilos; dinero y cantidades en enteros; sin migración nueva.
- **Depende de:** E1-71, E1-72 · **Estimación:** 4 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué pesar 100 piezas da un peso por pieza más confiable que pesar una? (2) ¿Qué ganas y qué pierdes al deducir «es una fracción» del tamaño en lugar de guardar una columna?

### E1-76 · Colocar costo a los productos sin costo
- **Objetivo:** desde cada aviso de productos sin costo («Colocar costo») y desde Inventario → «Productos sin costo», el dueño recorre uno por uno los productos activos sin costo y lo captura con o sin IVA, con la lista del proveedor como sugerencia; guardar es lo mismo que editar el costo en F10.
- **Conceptos:** [Reutilizar un camino de escritura], [Bloqueo optimista por revisión], [Dos campos que se calculan entre sí], [Diálogo encima de otro y dueño del teclado], [Ordenar por impacto]
- **Claude / tú:** Claude escribe el lector de productos sin costo, el puente, el recorrido, los botones de los avisos, el menú y la tecla, el ADR y las pruebas. Tú abres el estado de resultados en la tienda, oprimes «Colocar costo» y capturas los costos de lo más vendido.
- **Pruebas:** Vitest del lector con SQLite (regla de «sin costo», orden, sugerencia más barata), de las cajas de costo, del recorrido (Enter, F3, F4, Esc, PIN, lista vacía), de los avisos de F11 y del reporte del día; Playwright del aviso del estado de resultados al guardado en la base y la bitácora, y del menú y `Mayús F1`.
- **Criterios:** ADR 0110; dinero en enteros; costo guardado sin IVA en e6 por la misma petición de F10; sin migración.
- **Depende de:** E1-43, E1-51, E1-56, E1-66, E1-67 · **Estimación:** 3 h
- **Autoevaluación:** (modo automático: no aplica)
- **Entrevista:** (1) ¿Por qué guardar con la misma petición de F10 en lugar de un endpoint nuevo «setCost»? (2) Si dos cajas editan el mismo producto a la vez, ¿qué evita que una borre el cambio de la otra?
