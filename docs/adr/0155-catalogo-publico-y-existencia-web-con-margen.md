# ADR 0155: Catálogo público por negocio y existencia web con margen de seguridad

Estado: Aceptada · Fecha: 2026-12-26 · Concreta F3-01 y F3-02. Se apoya en los ADR 0004 (RLS por negocio), 0042 (matriz de permisos), 0091 y 0137 (páginas públicas sin sesión, política RLS de búsqueda y límites), 0129 (el Data API de Supabase queda cerrado), 0130 (panel en Cloud Run) y 0151 (libro de inventario por sucursal).

## Contexto
Cada negocio quiere una tienda en línea que se pueda encontrar en Google: sus productos, su precio con IVA y si hay o no. Todavía no hay carrito ni pago (F3-03 y F3-05 llegan después), pero el diseño debe dejarles lugar.

Hay tres riesgos:
- **Fugas.** La tabla `product` guarda el costo (`unit_cost_e6`), los códigos y las claves del SAT. Nada de eso debe salir. Un producto que el dueño no publicó tampoco.
- **Prometer de más.** La caja vende sin internet (regla de dominio). Mientras no sincroniza, el núcleo cree que hay más de lo que hay. Si la web muestra «disponible» con la última pieza, un cliente la pide y ya se vendió en el mostrador.
- **Abuso.** La página es pública y está en internet. Un robot puede pedir miles de búsquedas, y el núcleo es pequeño (ADR 0081).

## Opciones

**De dónde lee la tienda**
1. **El Data API de Supabase con una vista pública.** Descartado por el ADR 0129: el esquema `public` está cerrado y abrirlo exige un esquema `api` y otro ADR.
2. **Endpoints públicos del núcleo con un modelo de lectura angosto (*narrow read model*: solo los campos que la tienda necesita).** El núcleo arma cada respuesta con una consulta que nombra cada columna. El costo, los códigos y el SAT nunca entran en el `SELECT`.
3. **Copiar el catálogo publicado a un almacén aparte (JSON estático en un bucket).** Muy barato de servir, pero habría que regenerarlo en cada venta para la existencia, y es otra pieza que desplegar.

**Cómo se sabe de qué negocio es, sin sesión**
1. **Un identificador (*slug*: nombre corto para la URL, como `tlapaleria-torres`) en una tabla de ajustes de la tienda, con una política RLS de búsqueda**, igual que el folio de `/reparacion` (ADR 0137). Una transacción sin negocio fijado ve solo la fila del *slug* que puso en `app.storefront_slug`, y solo si la tienda está encendida. Después el núcleo fija ese negocio y lee los productos con el aislamiento normal.
2. **El id del negocio en la URL.** No es legible, no sirve para SEO y expone un identificador interno.
3. **Función `SECURITY DEFINER`.** Descartada por la misma razón que en los ADR 0091 y 0137.

**Cómo se muestra la existencia**
1. **El número exacto.** Dice al competidor cuánto se vende y promete lo que quizá ya se vendió.
2. **Tres estados calculados en el núcleo:** «disponible», «pocas piezas» y «agotado», con la existencia del libro menos un margen de seguridad. El número nunca sale del núcleo.
3. **Reservar existencia para la web.** Es lo que hará F3-04 durante el pago; para solo mirar es demasiado.

## Decisión
Opción 2 + 1 + 2.

### Núcleo: módulo `core/storefront`
- **Migración V57** (`create_storefront`), dos tablas con `tenant_id` y RLS forzada:
  - **`storefront_setting`** (una fila por negocio): `slug` único entre todos los negocios (minúsculas, dígitos y guiones, de 3 a 40), `display_name`, `description`, `enabled` (apagada al crearse), `safety_margin_milli` (margen de la tienda, en milésimas de la unidad base) y `low_stock_milli` (a partir de cuánto se dice «pocas piezas»).
  - **`storefront_product`**: qué productos publicó el dueño. Publicar es tener fila; despublicar la borra (son ajustes, no un libro). Guarda la categoría de la tienda (texto libre corto), una descripción, una foto opcional (una URL `https`, porque el catálogo aún no guarda imágenes) y un margen propio del producto que reemplaza al de la tienda.
  - **Política `storefront_setting_public_lookup`** (`FOR SELECT`, solo sin negocio fijado y con `enabled`): deja ver la fila cuyo *slug* puso la transacción en `app.storefront_slug`, o todas las encendidas cuando puso `app.storefront_directory = 'on'` (para el `sitemap.xml`; solo devuelve *slug* y fecha). No permite escribir.
- **Endpoints públicos** (`open` en la matriz, solo `GET`):
  - `GET /public/storefronts`: los *slugs* encendidos y su última fecha de cambio (para el `sitemap.xml`).
  - `GET /public/storefronts/{slug}`: nombre, descripción y categorías con cuántos productos tiene cada una.
  - `GET /public/storefronts/{slug}/products?query=&category=&page=`: página de 24 productos.
  - `GET /public/storefronts/{slug}/products/{id}`: un producto con su descripción.
  - `GET /public/storefronts/{slug}/sitemap`: los ids publicados y su fecha (hasta 5,000).
  - Un *slug* que no existe, una tienda apagada, un producto sin publicar, uno dado de baja, uno inactivo y uno sin precio dan **la misma** respuesta: `404 storefront_not_found` o `404 product_not_found`.
- **Qué sale de cada producto:** id, nombre, unidad base, precio con IVA (`unitPriceE4`, el mismo entero de la caja), categoría, foto, descripción y el estado de existencia. **Nada más:** ni costo, ni códigos, ni claves del SAT, ni la existencia en número, ni el margen. Una prueba revisa el JSON completo para que ninguna de esas llaves aparezca.
- **Existencia web (F3-02):** `disponible_web = existencia − margen`, donde la existencia es la suma del libro de todas las sucursales **sin** lo que va en tránsito (`BranchStock.onHandMilli`, la misma definición del ADR 0151) y el margen es el del producto o, si no tiene, el de la tienda.
  - `disponible_web ≤ 0` → `out_of_stock` («Agotado»).
  - `disponible_web ≤ low_stock_milli` → `low_stock` («Pocas piezas»).
  - Si no → `in_stock` («Disponible»).
  - El cálculo es una función pura (`WebAvailability`) con pruebas de cada borde. Lo que va en tránsito no cuenta: es mejor decir «agotado» de más que prometer una pieza que está en una camioneta.
- **Límites y caché:**
  - Las respuestas llevan `Cache-Control: public, max-age=60`. El núcleo guarda cada respuesta 30 segundos en memoria, con un tope de 2,000 entradas, para que mil visitas a la misma página cuesten una consulta.
  - Límite de 600 consultas por minuto en total y 300 por *slug*; después responde `429`. En memoria, suficiente para una instancia (ADR 0081), como los de `/factura`.
  - En el panel, por IP del visitante: 120 páginas de tienda por minuto.
  - El panel guarda cada respuesta pública un minuto en la caché de datos de Next (etiqueta `storefront`). Cuando el dueño guarda un cambio, el panel la olvida (`updateTag`) y el núcleo olvida la suya, así que el cambio se ve al momento en esa instancia.
- **Ajustes del dueño** (permiso nuevo **`storefront.manage`**, solo del dueño, porque encender la tienda publica el negocio en internet):
  - `GET/PUT /storefront/settings`: *slug*, nombre, descripción, encendida, margen y umbral de «pocas piezas». Un *slug* ocupado por otro negocio da `409 slug_taken`.
  - `GET /storefront/products?query=`: los productos del catálogo con si están publicados y sus datos de tienda.
  - `PUT /storefront/products/{id}` publica o cambia un producto; `DELETE /storefront/products/{id}` lo despublica.
  - Cada cambio queda en la bitácora de auditoría (`storefront.settings.changed`, `storefront.product.published`, `storefront.product.unpublished`).

### Panel (`apps/web`)
- **Tienda pública en `/tienda/{slug}`**, en el mismo `pos-web` (ADR 0130), fuera del `proxy` de sesión. Se arma en el servidor (*server-side rendering*: el HTML ya llega con los productos, que es lo que lee Google).
  - Lista con búsqueda (`?q=`), filtro por categoría (`?categoria=`) y páginas; página de producto en `/tienda/{slug}/producto/{id}`.
  - Precio con IVA en pesos, unidad («por metro») y el estado de existencia en palabras.
- **SEO básico:**
  - `title` y `description` por página, Open Graph y URL canónica (`<link rel="canonical">`) con `PANEL_BASE_URL`. Una búsqueda o un filtro apuntan su canónica a la lista sin filtros y piden `noindex`.
  - Datos estructurados JSON-LD `Product` con `Offer` (precio, `MXN`, `InStock`/`LimitedAvailability`/`OutOfStock`) en la página de producto, y `Store` en la portada de la tienda.
  - `robots.txt`: permite `/tienda/` y prohíbe todo lo demás (el panel, `/factura`, `/reparacion`, `/auth`). `sitemap.xml`: la portada de cada tienda encendida y cada producto publicado.
- **Ajustes del dueño en `/storefront`** (solo el dueño): encender o apagar la tienda, *slug*, nombre, descripción, margen y umbral, y una lista de productos con «Publicar» y sus campos de tienda.
- **Listo para el carrito (F3-03):** cada tarjeta ya trae el id del producto y su unidad, y el estado de existencia sale de la misma función que validará el pedido.

### Sin secretos ni variables nuevas
Reusa `PANEL_CORE_API_URL` y `PANEL_BASE_URL`. Secret Manager sigue en 6 de 6.

## Consecuencias
- **La existencia web se atrasa:** puede tener hasta un minuto de caché más lo que la caja tarde en sincronizar. El margen de seguridad existe justo para eso; el dueño lo sube si vende rápido sin internet.
- **Fotos por URL:** el dueño pega la dirección de una imagen ya publicada. El panel la muestra con `<img>` normal y `referrerpolicy="no-referrer"`; el servidor nunca la descarga, así que no hay riesgo de que el núcleo o el panel pidan una URL interna (*SSRF*). Cuando llegue el almacén de imágenes, esta columna se reemplaza.
- **Sin categorías en el catálogo:** la categoría es solo de la tienda. Si un día el catálogo tiene departamentos, se ofrecen como valor inicial.
- **Un producto sin precio no se publica en la web** aunque tenga fila: un precio de cero no es una oferta.
- **El *slug* es público y único:** al pedir uno ocupado, el dueño sabe que otro negocio lo tiene. Es información que ya se ve en la URL de esa tienda.
- **Orden de despliegue:** el núcleo con V57 antes que el panel; con un núcleo viejo la tienda responde «No encontramos esta tienda».
- **Renumerada de V55 a V57:** se escribió como V55 en paralelo con V54, V56 y V57; al fusionar, `main` ya tenía V56 (alta de negocio, ADR 0156), así que se renombró a la siguiente libre (ADR 0151, incidente del 26 de diciembre). La sesión de V57 hará lo mismo al fusionar.

## Alternativas descartadas
- **Data API de Supabase:** ver ADR 0129.
- **Mostrar el número de piezas:** útil para el cliente, pero promete lo que la caja quizá ya vendió y le da al competidor el ritmo de venta.
- **Generar la tienda como sitio estático en cada cambio:** más rápido de servir, pero la existencia cambia con cada venta y habría que regenerarla todo el tiempo.
