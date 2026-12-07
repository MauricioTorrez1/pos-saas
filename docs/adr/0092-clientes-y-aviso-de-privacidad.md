# ADR 0092: Clientes con aviso de privacidad, revisiones y borrado a petición

Estado: Aceptada · Fecha: 2026-12-06 · Concreta F2-04 y F2-05. Se apoya en los ADR 0001 (monolito modular), 0011 (dinero en enteros), 0042 (tabla de permisos), 0077 (cotizaciones en la caja) y en el modo automático (sin pedir permisos, se elige la opción recomendada y se registra aquí).

## Contexto
La Fase 2 empieza con clientes: el crédito (F2-09), los apartados (F2-08) y los abonos (F2-10) los necesitan, y las facturas ya piden RFC, régimen y uso del CFDI cada vez. Un cliente tiene datos personales, así que la Ley Federal de Protección de Datos Personales en Posesión de los Particulares (LFPDPPP) obliga a dar un aviso de privacidad antes de guardar, a restringir quién los ve y a atender una solicitud de borrado (derechos ARCO). La caja debe poder dar de alta a un cliente sin internet, como todo lo de mostrador.

## Decisiones

**Un módulo `customers` en el núcleo.** Tabla `customer` (Flyway V23) con `tenant_id` y RLS, como todas. Nombre obligatorio; teléfono solo con dígitos (y un `+` opcional) para buscar sin formato; correo, notas y datos fiscales opcionales. Los datos fiscales van todos o ninguno (RFC, razón social, régimen, código postal y uso del CFDI) y se validan con el mismo `FiscalDataValidator` de la facturación: el RFC genérico no se guarda en un cliente. `ModularStructureTest` agrega `customers` a la lista del ADR 0001.

**Sin aviso aceptado no se guarda nada.** El alta, en la caja y en el panel, muestra el aviso (versión 1, el mismo texto en los dos) y una casilla «El cliente aceptó el aviso de privacidad». Sin ella, la caja no escribe y el núcleo contesta 400 `privacyAccepted: required`. El cliente guarda la versión del aviso, cuándo lo aceptó y quién lo registró. Cuando cambie el aviso, la versión sube y se volverá a pedir.

**Permisos (ADR 0042).** `customer.read` es de todos los roles (buscar por nombre o teléfono, sin correo ni datos fiscales); `customer.write` y `customer.private.read` del dueño y el encargado; `customer.erase` solo del dueño. En la caja, cualquiera busca y da de alta (el mostrador lo necesita); ver la ficha completa, cambiarla o borrarla pide al dueño, o el PIN del dueño a la cajera. En el panel, `/customers` es del dueño y el encargado y solo el dueño ve «Borrar datos del cliente».

**La bitácora anota qué campos cambiaron, nunca los valores.** Guardar un RFC en la bitácora sería copiar el dato personal a un lugar que no se borra.

**La copia con la revisión más alta gana.** La caja y el panel suben `revision` en cada cambio. La caja manda el cliente entero como `customer.upserted` (contrato nuevo, con UUIDv7 e idempotencia de la cola) en la misma transacción que lo escribe. El núcleo acepta una revisión mayor; con una igual o menor se queda con la suya y la vuelve a publicar en el feed, para que la caja se corrija. La caja acepta del núcleo una revisión igual o mayor. El panel manda `expectedRevision` en cada cambio y recibe 409 con la revisión actual si otro lo cambió. El alta del panel lleva `Idempotency-Key`: repetirla devuelve el mismo cliente.

**Riesgo sin internet.** Dos cajas pueden cambiar al mismo cliente a la vez sin verse; gana la revisión más alta y, si empatan, la del núcleo. Se pierde, a lo más, un cambio de teléfono o de notas, que el dueño ve en la ficha. Para datos de contacto es aceptable; para dinero (F2-09) no, y por eso el crédito tendrá su propio libro.

**Nunca se borra la fila; se borran los datos.** Las ventas apuntan al cliente. «Dar de baja» lo oculta de la búsqueda (`is_active`). «Borrar datos del cliente» (solo el dueño, sin deshacer) vacía nombre, teléfono, correo, datos fiscales y notas, pone `erased_at` y deja la fila como «Cliente borrado»; las ventas conservan sus totales. Un disparador en el núcleo y en la caja impide que un cliente borrado vuelva a tener datos, venga de donde venga.

**La venta y la cotización nombran a su cliente.** La caja guarda `sale.customer_id` (migración local 32, con un disparador que impide cambiarlo después) y lo manda en `sale.completed` como `customerId` opcional; el núcleo lo guarda en `sale.customer_id`. Las cotizaciones guardan el cliente registrado, si se eligió, además del nombre y teléfono libres de F2-07.

**El historial lee tablas de otros módulos, solo para leer.** `CustomerHistory` une compras (`sale`), devoluciones (`sale_return`) y facturas (`invoice`) del cliente, más nuevas primero, con paginación y los totales comprados y devueltos en centavos. Lo hace con una consulta de solo lectura, como ya lo hacen los reportes y la facturación, en vez de un evento por cada venta: un índice por `(tenant_id, customer_id)` lo deja en menos de 300 ms (lo mide `CustomersApiTest`). En la caja, el historial muestra las ventas, devoluciones y cotizaciones que tiene la caja; las facturas solo se ven en el panel, porque viven en el núcleo.

## Alternativas descartadas
- **Borrado físico.** Rompería las ventas y los reportes que apuntan al cliente; borrar los datos cumple con la cancelación de la LFPDPPP sin tocar la contabilidad.
- **Bloquear el cliente mientras se edita.** Sin internet no hay quien reparta el candado; la revisión resuelve el caso común y el panel avisa del choque.
- **Ver la ficha completa en la caja sin PIN.** La cajera no necesita el RFC ni el correo para vender; para facturar ya existe el flujo de la factura.
- **Un evento por venta para armar el historial.** Duplicaría datos de ventas en el módulo de clientes sin ganar nada en una sola base de datos.

## Consecuencias
- F2-08, F2-09 y F2-10 ya tienen a quién ligar apartados, crédito y abonos.
- El aviso de privacidad integral (el documento largo) lo debe tener el negocio impreso en el mostrador; la caja muestra el aviso simplificado.
- Pendiente: un reporte de los datos de un cliente para atender una solicitud de acceso (la «A» de ARCO); hoy se atiende con la ficha del panel.
