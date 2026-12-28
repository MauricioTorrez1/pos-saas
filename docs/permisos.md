# Permisos por rol

Este documento es para que Mauricio lo revise con su familia: quién puede hacer qué en el sistema. La tabla se genera desde el código (`EndpointPermissions` y `Permission` en `services/core`) y una prueba rompe CI si este archivo y el código dejan de coincidir. Decisión: [ADR 0042](adr/0042-roles-y-permisos-por-endpoint.md).

## Los tres roles

| Rol | Quién es | Idea general |
| --- | --- | --- |
| Dueño (`owner`) | El dueño del negocio | Todo, incluido cambiar precios y los roles de los demás |
| Encargado (`manager`) | Almacenista o encargado de turno de confianza | La operación diaria: productos, importaciones, facturas y reportes. No cambia precios ni roles |
| Cajero (`cashier`) | Quien atiende el mostrador | Consulta productos y vende. No cambia precios ni ve reportes |

El técnico de taller todavía no tiene rol propio: llega con el módulo de taller. Mientras tanto, quien repare equipos y no deba tocar precios entra como cajero.

## Roles personalizados (F4-07)

Además de los tres de siempre, el dueño puede crear roles a su medida en el panel, en «Personas» → «Roles» ([ADR 0142](adr/0142-roles-configurables.md)). Por ejemplo, «Cajero de fin de semana», que además ve los reportes, o «Encargado de bodega», que también cambia precios.

- Cada rol se basa en **Encargado** o en **Cajero**. La base decide lo que no está en la tabla: qué hace la persona en la caja sin internet y de quién puede cambiar el PIN. Los permisos se eligen uno por uno de la lista de abajo.
- Los tres roles de siempre no se pueden cambiar. Encargado y Cajero se pueden **copiar** para empezar uno nuevo.
- Algunos permisos son **solo del dueño** y ningún otro rol los puede tener: `user.read`, `user.invite`, `user.role.change`, `user.deactivate`, `role.manage`, `promotion.manage`, `pricing.settings`, `invoice.settings`, `customer.erase`, `fraud.alert.manage`, `accounting.manage`, `branch.manage`, `business.setup`, `storefront.manage`, `integration.manage`, `module.manage` y `controlled.sale.view`. Así nadie puede darse más poder ni volverse dueño de hecho.
- Un cambio de rol, o de los permisos de un rol, aplica en la siguiente acción de la persona, sin que tenga que volver a entrar.
- Un rol que alguien todavía tiene no se puede borrar: primero se le da otro rol a esa persona.

## Tabla de permisos

Cada fila es un endpoint de la API. «Sí» quiere decir que el rol puede llamarlo; «—» que recibe 403 (y el intento queda en la bitácora). Un endpoint que no está en la tabla se rechaza para todos hasta que alguien decida quién lo puede usar. Los endpoints de productos, importaciones, precios, facturas y reportes se construyen en tareas posteriores; se listan desde ahora para que la familia decida con tiempo.

<!-- matrix:begin -->
| Endpoint | Permiso | Dueño | Encargado | Cajero |
| --- | --- | :---: | :---: | :---: |
| `GET /me` | (authenticated) | Sí | Sí | Sí |
| `POST /sync/push` | (device) | — | — | — |
| `GET /sync/pull` | (device) | — | — | — |
| `GET /sync/branch-pull` | (device) | — | — | — |
| `GET /sync/business-setup` | (device) | — | — | — |
| `POST /coupons/redemptions` | (device) | — | — | — |
| `DELETE /coupons/redemptions/{id}` | (device) | — | — | — |
| `GET /users` | `user.read` | Sí | — | — |
| `POST /users/invitations` | `user.invite` | Sí | — | — |
| `PUT /users/{id}/role` | `user.role.change` | Sí | — | — |
| `POST /users/{id}/deactivate` | `user.deactivate` | Sí | — | — |
| `GET /roles` | `role.manage` | Sí | — | — |
| `POST /roles` | `role.manage` | Sí | — | — |
| `PUT /roles/{id}` | `role.manage` | Sí | — | — |
| `DELETE /roles/{id}` | `role.manage` | Sí | — | — |
| `PUT /users/{id}/pin` | `pin.set` | Sí | Sí | — |
| `POST /users/{id}/pin/verify` | `pin.verify` | Sí | Sí | Sí |
| `POST /registers/enrollment-codes` | `register.enrollment.issue` | Sí | Sí | — |
| `POST /registers/{id}/revoke` | `register.revoke` | Sí | Sí | — |
| `POST /registers/enroll` | (public) | Sí | Sí | Sí |
| `GET /branches` | `report.view` | Sí | Sí | — |
| `POST /branches` | `branch.manage` | Sí | — | — |
| `PUT /branches/{id}` | `branch.manage` | Sí | — | — |
| `GET /branches/stock` | `report.view` | Sí | Sí | — |
| `GET /branches/summary` | `report.view` | Sí | Sí | — |
| `GET /setup` | `business.setup` | Sí | — | — |
| `PUT /setup` | `business.setup` | Sí | — | — |
| `GET /plan` | `business.setup` | Sí | — | — |
| `GET /transfers` | `report.view` | Sí | Sí | — |
| `GET /transfers/{id}` | `report.view` | Sí | Sí | — |
| `GET /business/modules` | `report.view` | Sí | Sí | — |
| `GET /business/modules/available` | `report.view` | Sí | Sí | — |
| `PUT /business/modules/{module}` | `module.manage` | Sí | — | — |
| `GET /dining/tables` | `report.view` | Sí | Sí | — |
| `POST /dining/tables` | `module.manage` | Sí | — | — |
| `PUT /dining/tables/{id}` | `module.manage` | Sí | — | — |
| `GET /dining/stations` | `report.view` | Sí | Sí | — |
| `POST /dining/stations` | `module.manage` | Sí | — | — |
| `PUT /dining/stations/{id}` | `module.manage` | Sí | — | — |
| `GET /reports/controlled-sales` | `controlled.sale.view` | Sí | — | — |
| `GET /products` | `product.read` | Sí | Sí | Sí |
| `POST /products` | `product.write` | Sí | Sí | — |
| `GET /products/{id}` | `product.read` | Sí | Sí | Sí |
| `PATCH /products/{id}` | `product.write` | Sí | Sí | — |
| `DELETE /products/{id}` | `product.write` | Sí | Sí | — |
| `PATCH /products/{id}/price` | `price.change` | Sí | — | — |
| `GET /products/{id}/composition` | `product.read` | Sí | Sí | Sí |
| `PUT /products/{id}/composition` | `price.change` | Sí | — | — |
| `POST /imports/catalog` | `catalog.import` | Sí | Sí | — |
| `POST /imports/catalog/workbook` | `catalog.import` | Sí | Sí | — |
| `POST /imports/catalog/workbook/sheets` | `catalog.import` | Sí | Sí | — |
| `POST /price-changes` | `price.change` | Sí | — | — |
| `POST /labels` | `product.read` | Sí | Sí | Sí |
| `GET /discrepancies` | `discrepancy.view` | Sí | Sí | — |
| `GET /discrepancies/{id}` | `discrepancy.view` | Sí | Sí | — |
| `POST /discrepancies/{id}/resolution` | `discrepancy.resolve` | Sí | Sí | — |
| `GET /quarantine` | `discrepancy.view` | Sí | Sí | — |
| `GET /quarantine/{id}` | `discrepancy.view` | Sí | Sí | — |
| `POST /quarantine/{id}/resolution` | `discrepancy.resolve` | Sí | Sí | — |
| `GET /invoices` | `invoice.issue` | Sí | Sí | — |
| `POST /invoices` | `invoice.issue` | Sí | Sí | — |
| `GET /invoices/global` | `invoice.issue` | Sí | Sí | — |
| `GET /invoices/global/preview` | `invoice.issue` | Sí | Sí | — |
| `POST /invoices/global` | `invoice.issue` | Sí | Sí | — |
| `POST /invoices/{id}/cancel` | `invoice.cancel` | Sí | — | — |
| `POST /invoices/{id}/cancellation-refresh` | `invoice.cancel` | Sí | — | — |
| `POST /invoices/global/{id}/cancel` | `invoice.cancel` | Sí | — | — |
| `POST /invoices/global/{id}/cancellation-refresh` | `invoice.cancel` | Sí | — | — |
| `GET /invoices/credit-notes` | `invoice.issue` | Sí | Sí | — |
| `GET /invoices/credit-notes/candidates` | `invoice.issue` | Sí | Sí | — |
| `POST /invoices/credit-notes` | `invoice.issue` | Sí | Sí | — |
| `GET /invoices/payments` | `invoice.issue` | Sí | Sí | — |
| `POST /invoices/{id}/payments` | `invoice.issue` | Sí | Sí | — |
| `POST /invoices/payments/{id}/cancel` | `invoice.cancel` | Sí | — | — |
| `POST /invoices/payments/{id}/cancellation-refresh` | `invoice.cancel` | Sí | — | — |
| `GET /invoices/settings` | `invoice.issue` | Sí | Sí | — |
| `PUT /invoices/settings` | `invoice.settings` | Sí | — | — |
| `GET /public/self-invoice/challenge` | (public) | Sí | Sí | Sí |
| `POST /public/self-invoice/lookup` | (public) | Sí | Sí | Sí |
| `POST /public/self-invoice` | (public) | Sí | Sí | Sí |
| `GET /public/self-invoice/files/{kind}` | (public) | Sí | Sí | Sí |
| `PUT /repairs/{orderId}/photos/{photoId}` | (device) | — | — | — |
| `GET /repairs/{orderId}/photos` | `repair.photo.view` | Sí | Sí | — |
| `GET /repairs` | `repair.read` | Sí | Sí | — |
| `GET /repairs/{orderId}` | `repair.read` | Sí | Sí | — |
| `GET /public/repair-status/challenge` | (public) | Sí | Sí | Sí |
| `POST /public/repair-status/lookup` | (public) | Sí | Sí | Sí |
| `GET /public/signup/challenge` | (public) | Sí | Sí | Sí |
| `POST /public/signup` | (public) | Sí | Sí | Sí |
| `GET /public/storefronts` | (public) | Sí | Sí | Sí |
| `GET /public/storefronts/{slug}` | (public) | Sí | Sí | Sí |
| `GET /public/storefronts/{slug}/products` | (public) | Sí | Sí | Sí |
| `GET /public/storefronts/{slug}/products/{id}` | (public) | Sí | Sí | Sí |
| `GET /public/storefronts/{slug}/sitemap` | (public) | Sí | Sí | Sí |
| `GET /public/storefronts/{slug}/checkout` | (public) | Sí | Sí | Sí |
| `GET /public/storefronts/{slug}/orders/challenge` | (public) | Sí | Sí | Sí |
| `POST /public/storefronts/{slug}/orders` | (public) | Sí | Sí | Sí |
| `GET /public/storefronts/{slug}/orders/{id}` | (public) | Sí | Sí | Sí |
| `GET /storefront/settings` | `storefront.manage` | Sí | — | — |
| `PUT /storefront/settings` | `storefront.manage` | Sí | — | — |
| `GET /storefront/products` | `storefront.manage` | Sí | — | — |
| `PUT /storefront/products/{id}` | `storefront.manage` | Sí | — | — |
| `DELETE /storefront/products/{id}` | `storefront.manage` | Sí | — | — |
| `GET /storefront/order-settings` | `storefront.manage` | Sí | — | — |
| `PUT /storefront/order-settings` | `storefront.manage` | Sí | — | — |
| `GET /storefront/orders` | `storefront.manage` | Sí | — | — |
| `GET /storefront/orders/{id}` | `storefront.manage` | Sí | — | — |
| `GET /storefront/orders/{id}/sale` | `storefront.manage` | Sí | — | — |
| `POST /storefront/orders/{id}/cancel` | `storefront.manage` | Sí | — | — |
| `GET /reports/sales` | `report.view` | Sí | Sí | — |
| `GET /reports/fiscal-pending` | `report.view` | Sí | Sí | — |
| `GET /pricing/settings` | `pricing.settings` | Sí | — | — |
| `PUT /pricing/settings` | `pricing.settings` | Sí | — | — |
| `GET /promotions/rules` | `promotion.manage` | Sí | — | — |
| `POST /promotions/rules` | `promotion.manage` | Sí | — | — |
| `PUT /promotions/rules/{id}` | `promotion.manage` | Sí | — | — |
| `DELETE /promotions/rules/{id}` | `promotion.manage` | Sí | — | — |
| `GET /promotions/combos/quote` | `promotion.manage` | Sí | — | — |
| `GET /promotions/combos/decisions` | `promotion.manage` | Sí | — | — |
| `POST /promotions/combos/approvals` | `promotion.manage` | Sí | — | — |
| `POST /promotions/combos/dismissals` | `promotion.manage` | Sí | — | — |
| `GET /fraud-alerts` | `fraud.alert.manage` | Sí | — | — |
| `GET /fraud-alerts/settings` | `fraud.alert.manage` | Sí | — | — |
| `PUT /fraud-alerts/settings` | `fraud.alert.manage` | Sí | — | — |
| `POST /fraud-alerts/evaluate` | `fraud.alert.manage` | Sí | — | — |
| `GET /fraud-alerts/{id}` | `fraud.alert.manage` | Sí | — | — |
| `POST /fraud-alerts/{id}/acknowledge` | `fraud.alert.manage` | Sí | — | — |
| `POST /fraud-alerts/{id}/dismiss` | `fraud.alert.manage` | Sí | — | — |
| `GET /accounting/accounts` | `accounting.manage` | Sí | — | — |
| `POST /accounting/accounts` | `accounting.manage` | Sí | — | — |
| `PUT /accounting/accounts/{id}` | `accounting.manage` | Sí | — | — |
| `GET /accounting/sat-codes` | `accounting.manage` | Sí | — | — |
| `GET /accounting/entries` | `accounting.manage` | Sí | — | — |
| `POST /accounting/entries` | `accounting.manage` | Sí | — | — |
| `POST /accounting/entries/generate` | `accounting.manage` | Sí | — | — |
| `GET /accounting/entries/{id}` | `accounting.manage` | Sí | — | — |
| `POST /accounting/entries/{id}/reverse` | `accounting.manage` | Sí | — | — |
| `GET /accounting/trial-balance` | `accounting.manage` | Sí | — | — |
| `GET /accounting/income-statement` | `accounting.manage` | Sí | — | — |
| `GET /accounting/vat-summary` | `accounting.manage` | Sí | — | — |
| `GET /accounting/settings` | `accounting.manage` | Sí | — | — |
| `PUT /accounting/settings` | `accounting.manage` | Sí | — | — |
| `GET /accounting/export/entries.csv` | `accounting.manage` | Sí | — | — |
| `GET /accounting/export/trial-balance.csv` | `accounting.manage` | Sí | — | — |
| `GET /accounting/export/vat-summary.csv` | `accounting.manage` | Sí | — | — |
| `GET /accounting/export/catalog.xml` | `accounting.manage` | Sí | — | — |
| `GET /accounting/export/trial-balance.xml` | `accounting.manage` | Sí | — | — |
| `GET /promotions/discrepancies` | `promotion.manage` | Sí | — | — |
| `POST /promotions/discrepancies/{id}/review` | `promotion.manage` | Sí | — | — |
| `GET /coupons` | `promotion.manage` | Sí | — | — |
| `POST /coupons` | `promotion.manage` | Sí | — | — |
| `PUT /coupons/{id}` | `promotion.manage` | Sí | — | — |
| `DELETE /coupons/{id}` | `promotion.manage` | Sí | — | — |
| `GET /customers` | `customer.read` | Sí | Sí | Sí |
| `POST /customers` | `customer.write` | Sí | Sí | — |
| `GET /customers/{id}` | `customer.private.read` | Sí | Sí | — |
| `PATCH /customers/{id}` | `customer.write` | Sí | Sí | — |
| `POST /customers/{id}/erase` | `customer.erase` | Sí | — | — |
| `GET /customers/{id}/history` | `customer.private.read` | Sí | Sí | — |
| `PUT /customers/{id}/credit-limit` | `customer.credit` | Sí | — | — |
| `GET /customers/{id}/statement` | `receivables.read` | Sí | Sí | — |
| `GET /receivables/aging` | `receivables.read` | Sí | Sí | — |
| `GET /api-keys` | `integration.manage` | Sí | — | — |
| `POST /api-keys` | `integration.manage` | Sí | — | — |
| `POST /api-keys/{id}/revoke` | `integration.manage` | Sí | — | — |
| `GET /webhooks` | `integration.manage` | Sí | — | — |
| `POST /webhooks` | `integration.manage` | Sí | — | — |
| `PUT /webhooks/{id}` | `integration.manage` | Sí | — | — |
| `DELETE /webhooks/{id}` | `integration.manage` | Sí | — | — |
| `POST /webhooks/{id}/rotate-secret` | `integration.manage` | Sí | — | — |
| `POST /webhooks/{id}/test` | `integration.manage` | Sí | — | — |
| `GET /webhooks/{id}/deliveries` | `integration.manage` | Sí | — | — |
| `GET /api/v1/openapi.yaml` | (public) | Sí | Sí | Sí |
| `GET /api/v1/products` | (llave `catalog:read`) | — | — | — |
| `GET /api/v1/products/{id}` | (llave `catalog:read`) | — | — | — |
| `GET /api/v1/stock` | (llave `stock:read`) | — | — | — |
| `GET /api/v1/sales` | (llave `sales:read`) | — | — | — |
| `GET /api/v1/sales/{id}` | (llave `sales:read`) | — | — | — |
<!-- matrix:end -->

Las filas «(llave `…`)» no las abre ninguna persona: solo un programa del negocio con una llave de API (`Authorization: ApiKey posk_…`) que tenga ese alcance (F4-10, ADR 0157). Una llave no abre ningún otro endpoint.

## Qué significa cada permiso

| Permiso | En palabras sencillas |
| --- | --- |
| `product.read` | Ver productos, sus códigos y sus precios |
| `product.write` | Dar de alta, editar y borrar (de forma lógica, sin perder el historial) productos, con sus códigos y presentaciones (no su precio: eso es `price.change`) |
| `catalog.import` | Cargar el catálogo desde un archivo, por ejemplo el de Eleventa |
| `price.change` | Cambiar un precio, uno por uno o en bloque; también poner precio al dar de alta un producto |
| `discrepancy.view` | Ver las diferencias entre lo que dice la caja y lo que dice el servidor, y las operaciones que el servidor apartó en cuarentena |
| `discrepancy.resolve` | Resolver una diferencia o una cuarentena: aplicarla, corregirla o rechazarla con un motivo. Es definitivo y queda en la bitácora con quién y cuándo |
| `invoice.issue` | Emitir una factura |
| `invoice.cancel` | Cancelar una factura ante el SAT |
| `invoice.settings` | Cambiar los ajustes de facturación del negocio, como qué hacer con una venta que ya está en una global (ADR 0093) |
| `pricing.settings` | Ver y cambiar los ajustes de precios del negocio, como el margen mínimo que debe respetar cualquier combo sugerido (ADR 0136) |
| `promotion.manage` | Ver, crear, cambiar y quitar las reglas de promoción, que cambian lo que cobra cada caja (ADR 0141), y aprobar o descartar los combos sugeridos (ADR 0149) |
| `fraud.alert.manage` | Ver las alertas de posible fraude (devoluciones, faltantes en el corte, bajadas de precio y movimientos a deshoras), marcarlas como revisadas o descartadas y elegir sus umbrales (ADR 0146). Solo el dueño, porque hablan del personal |
| `accounting.manage` | Ver y capturar la contabilidad del negocio: catálogo de cuentas, pólizas (automáticas por corte, manuales y reversiones), balanza de comprobación, estado de resultados contable, IVA del periodo, el RFC para el SAT y las descargas en CSV y XML (ADR 0150). Solo el dueño, porque son los números del negocio completo |
| `branch.manage` | Crear sucursales y cambiarles el nombre (ADR 0151). Solo el dueño, porque una sucursal reparte el inventario y los cortes |
| `business.setup` | Correr el asistente por giro (unidades, categorías, IVA, módulos, atajos y encabezado del ticket) y ver el plan, sus límites y sus módulos (ADR 0156). Solo el dueño, porque cambia cómo arranca todo el negocio |
| `storefront.manage` | Encender o apagar la tienda en línea, elegir su dirección y su margen de existencia, y decidir qué productos se ven en internet (ADR 0155); ver y cancelar los pedidos web y decidir cómo se reciben (ADR 0162). Solo el dueño, porque publica el negocio y los pedidos traen datos de contacto de los clientes |
| `integration.manage` | Crear y revocar llaves de la API pública y registrar webhooks (ADR 0157). Solo el dueño, porque una llave o un webhook entregan datos del negocio a otro programa |
| `module.manage` | Encender o apagar los módulos del negocio (mesas y comandas, farmacia) y dibujar el plano de mesas y las estaciones de cocina (ADR 0158). Solo el dueño, porque cambia lo que ve cada caja |
| `controlled.sale.view` | Ver las ventas con receta médica: médico, cédula, fecha y folio de la receta y si se retuvo (ADR 0158). Solo el dueño, porque lleva datos de los médicos |
| `report.view` | Ver los reportes de ventas y el de productos que aún no se pueden facturar |
| `user.read` | Ver a las personas del negocio y si tienen cuenta en el panel |
| `user.invite` | Invitar a una persona al panel por correo, con su rol |
| `user.role.change` | Cambiar el rol de una persona, a uno de los tres de siempre o a uno personalizado |
| `role.manage` | Ver, crear, cambiar y borrar los roles personalizados del negocio (ADR 0142) |
| `user.deactivate` | Dar de baja a una persona: deja de entrar al panel y su cuenta se borra. La historia de sus ventas se conserva |
| `pin.set` | Poner o cambiar el PIN de una persona (el encargado solo el de cajeros y el suyo) |
| `pin.verify` | Comprobar un PIN (el cajero solo el suyo) |
| `register.enrollment.issue` | Generar el código de un solo uso que registra una caja nueva |
| `register.revoke` | Dar de baja una caja (perdida, robada o reemplazada): deja de enviar al instante |
| `customer.read` | Buscar clientes por nombre o teléfono, sin su correo ni sus datos fiscales |
| `customer.write` | Dar de alta y editar clientes |
| `customer.private.read` | Ver todo el cliente: su correo, sus datos fiscales y su historial de compras |
| `customer.erase` | Borrar los datos personales de un cliente que lo pidió (ley de protección de datos). No se puede deshacer |
| `customer.credit` | Poner o quitar el límite de crédito de un cliente (cuánto se le puede fiar) |
| `receivables.read` | Ver lo que deben los clientes: la antigüedad de saldos y el estado de cuenta de cada uno |
| `repair.photo.view` | Ver las fotos que la caja tomó al recibir un equipo para reparar, con enlaces que duran cinco minutos (ADR 0164). La página pública de reparaciones nunca las muestra |
| `repair.read` | Ver en el panel las órdenes de reparación, su estado y su cliente (ADR 0167). Si el cliente pidió borrar sus datos, la orden ya no muestra su nombre ni su teléfono |

## Reglas que no están en la tabla

- Un negocio siempre tiene al menos un dueño activo: el último dueño no puede bajarse el rol, ni a uno personalizado (el sistema responde 409).
- Un cambio de rol, cada alta, cambio o baja de un rol personalizado y cada acceso denegado quedan en la bitácora de auditoría, que nadie puede editar.
- El rol y sus permisos se leen de la base de datos en cada petición, no del token de inicio de sesión: un cambio de rol aplica de inmediato.
- Una persona desactivada, o con sesión pero sin registro en el negocio, no puede llamar nada protegido; solo `GET /me`.
- `POST /registers/enroll` no pide sesión: el código de enrolamiento es la credencial, dura 15 minutos y sirve una sola vez.
- Los cuatro `/public/self-invoice/**` no piden sesión: son el portal de autofactura (ADR 0091). Cada búsqueda y cada timbrado piden un reto anti-bots resuelto, el código del ticket y su total; la descarga usa un enlace firmado que dura un día.
- Los dos `/public/repair-status/**` no piden sesión: son la consulta pública de una reparación (ADR 0137). Cada consulta pide un reto anti-bots resuelto, el folio y el teléfono del cliente, y solo devuelve el estado y sus fechas.
- Los dos `/public/signup/**` no piden sesión: son el alta de un negocio nuevo (ADR 0156). Cada alta pide un reto anti-bots resuelto y el núcleo acepta pocas por hora y por correo; la cuenta del dueño llega por correo y pide TOTP al entrar.
- Cinco PIN incorrectos seguidos bloquean ese PIN cinco minutos.
- Las cajas se identifican con su credencial de dispositivo, no con estos roles: `POST /sync/push`, `GET /sync/pull` y `GET /sync/branch-pull` solo los abre una caja enrolada (ninguna persona, ni el dueño) y una caja dada de baja deja de enviar.

## Preguntas para la familia

1. ¿El encargado debe poder cambiar precios? Hoy no (RF-008 solo prohíbe al cajero, pero «mínimo privilegio» pide empezar cerrado). Si la respuesta es sí para alguien en particular, basta con un rol personalizado con `price.change`.
2. ¿El cajero debe ver reportes de ventas? Hoy no.
3. ¿Quién cancela facturas? Hoy solo el dueño.
4. ¿Hace falta un rol de técnico distinto del cajero? Ya se puede crear como rol personalizado.
