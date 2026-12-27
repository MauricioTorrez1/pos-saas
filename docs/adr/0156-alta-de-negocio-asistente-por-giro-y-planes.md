# ADR 0156: Alta de negocio en autoservicio, asistente por giro y planes con límites que nunca frenan la venta

Estado: Aceptada (modo automático) · Fecha: 2026-12-26 · Concreta F4-01, F4-02 y F4-03. Se apoya en los ADR 0091 y 0137 (reto de trabajo, campo trampa y límites de las páginas públicas), 0115, 0118 y 0122 (Supabase Auth, *hook* que falla cerrado, invitaciones y TOTP obligatorio del dueño), 0117 (alta de cajas con llave), 0142 (permisos solo del dueño), 0151 (sucursal principal) y 0152 (recetas y modificadores). F4-04 (cobro de la suscripción) queda fuera.

## Contexto
Hasta hoy un negocio nace a mano: el operador corre `StoreBootstrapCommand` (ADR 0117) y liga al primer dueño con `link-first-owner.sql` (ADR 0122). Para vender el sistema como SaaS, una persona debe poder crear su negocio sola desde el panel, arrancar con la configuración de su giro (la heladería de la familia es el siguiente piloto, F4-15) y quedar en un plan que habilite módulos y ponga límites. La regla de oro sigue: **la caja siempre vende y sincroniza**, aunque el negocio rebase su plan o esté sin internet.

## Opciones

**Cómo se crea la cuenta del dueño**
1. **El endpoint público `/auth/v1/signup` de Supabase** (con Turnstile en `gotrue_meta_security`) y después una llamada del panel al núcleo con el token. No funciona sin tocar seguridad: el *hook* del token (V32, ADR 0118) **falla cerrado** y no da token a una cuenta sin negocio, así que la persona no podría ni entrar a crear su negocio. Habría que abrir el *hook* a cuentas sin negocio y encender el registro público en Supabase, que deja a cualquiera crear cuentas.
2. **Un endpoint público del núcleo que crea el negocio y la cuenta con la invitación que ya existe** (AUTH-05): el núcleo llama a `POST /auth/v1/invite` con su llave secreta, Supabase manda el correo, la persona pone su contraseña (con la revisión de Pwned Passwords) y al entrar el panel le **exige** dar de alta su TOTP, porque es dueño (ADR 0122, punto 6; el núcleo responde `mfa_required` a un dueño sin `aal2`). Sin tocar el *hook* ni Supabase.

**Protección contra robots**
1. **Turnstile.** Su llave secreta vive en Supabase; ponerla en el núcleo pide una versión más de Secret Manager (6 de 6 gratuitas, ADR 0130) y manda datos del visitante a un tercero. Es lo mismo que descartó el ADR 0137.
2. **El reto de trabajo del núcleo (`ProofOfWork`), el campo trampa y los límites por IP del panel**, como `/factura` y `/reparacion`. Sin secreto nuevo.

**Dónde viven los planes**
1. **Una tabla de catálogo de planes** editable sin despliegue.
2. **Un `enum` en el código** con sus límites y módulos, más una tabla `tenant_plan` con el plan de cada negocio. Los límites se prueban con el código y cambian con una versión; F4-04 agregará precios.

**Qué pasa al rebasar un límite**
1. Bloquear todo (incluida la venta) hasta pagar.
2. **Bloquear solo las acciones de administración que agregan algo** (sucursal, caja, persona, producto desde el panel) con un mensaje claro, y nunca la venta, la sincronización ni el alta de una caja con una llave ya emitida.

## Decisión
Opción 2 en las cuatro preguntas.

### F4-01 · Alta de negocio (`POST /public/signup`, módulo `signup`)
- **Página pública `/alta`** del panel, fuera del `proxy` de sesión (como `/reparacion`). Pide nombre de la persona, correo, nombre del negocio, dirección corta (*slug*, sugerida desde el nombre), RFC opcional y giro. La *Server Action* valida el formato, aplica **3 altas y 10 retos por IP por hora**, rechaza el campo trampa con la misma respuesta que un reto fallido y llama al núcleo.
- **Núcleo, endpoints abiertos** en la matriz (ADR 0042) con `Cache-Control: no-store`: `GET /public/signup/challenge` (el mismo reto) y `POST /public/signup` con `Idempotency-Key`. Límites en memoria (ADR 0081): **30 altas por hora en total** (`signup.per-hour`) y **3 por correo por día**, contando el correo por su SHA-256 para no guardarlo en claro.
- **Validación:** *slug* de 3 a 40 minúsculas, dígitos y guiones (sin guion al inicio, al final ni doble), con una lista de palabras reservadas (`admin`, `api`, `www`, `alta`, `tienda`…); RFC de persona moral o física con el formato del SAT; nombre del negocio de 1 a 80 caracteres.
- **Idempotencia:** la `Idempotency-Key` (UUIDv7 que genera la página al abrirse) **se vuelve el id del negocio**. Repetirla con el mismo *slug* devuelve el mismo negocio con 200 y no manda otro correo; con otro *slug*, `409 idempotency_conflict` (así una llave adivinada no dice nada de un negocio ajeno).
- **¿El *slug* está libre?** La seguridad por filas (RLS) no deja ver otros negocios. Una política nueva `tenant_signup_slug_lookup` (solo `SELECT`, solo sin negocio fijado) deja ver el negocio cuyo *slug* puso la transacción en `app.signup_slug`, igual que el folio de `/reparacion`. Se revisa **antes** de crear la cuenta, para no mandar un correo a quien no se va a crear. Un empate entre dos altas simultáneas lo resuelve el índice único y la segunda borra su cuenta.
- **Orden y atomicidad** (como las invitaciones, ADR 0122 punto 13): primero la cuenta en Supabase, **fuera** de toda transacción; después, en **una sola** transacción con el negocio nuevo fijado: `tenant` (nombre, *slug*, RFC, giro), sucursal `MATRIZ` «Sucursal principal» marcada como principal, el dueño en `app_user`, el vínculo `auth_identity` que lee el *hook*, el plan **Gratis**, la configuración del giro (F4-02) y la bitácora `tenant.signed_up` (sin el correo). Si algo falla se borra la cuenta y no queda nada a medias. Un correo con cuenta da `409 account_exists` («inicia sesión»); un núcleo sin llave de invitaciones, `503`.
- **No se crea caja:** el dueño la da de alta con su llave desde «Sucursales» (ADR 0151), que ya cuenta contra el plan.

### F4-02 · Asistente por giro (`GET/PUT /setup`)
- **Tabla `tenant_setup`** (una fila por negocio, RLS forzada): giro (`hardware`, `ice_cream`, `other`), módulos elegidos, unidades, categorías sugeridas, tasa de IVA por omisión, si los precios incluyen IVA, encabezado del ticket, atajos de teclado sugeridos (JSON) y una revisión que sube cada vez.
- **Valores por giro** (`BusinessDefaults`):
  - **Ferretería:** pieza, metro, kilo y litro; categorías de ferretería (Herramientas, Plomería, Electricidad…); IVA 16 %; módulos compras, facturación, promociones y reparaciones; lotes y series apagados; margen mínimo 15 %.
  - **Heladería:** pieza, kilo y litro; Helados, Paletas, Aguas frescas, Toppings…; IVA 16 % (el helado no entra en la tasa 0 % de alimentos; el contador lo confirma); módulos **recetas y modificadores**, promociones y facturación; lotes y series apagados; margen mínimo 30 %.
  - **Otro:** pieza; «General»; IVA 16 %; facturación y promociones; margen 15 %.
- **Se puede repetir sin duplicar:** aplicar es un *upsert* de la única fila del negocio (las categorías y unidades son listas dentro de ella, no filas sueltas). El margen mínimo (`pricing_setting`, ADR 0136) solo se siembra si el dueño nunca lo fijó, para no pisar su decisión. Cada aplicación deja `business.setup_applied` en la bitácora.
- **Solo el dueño** (permiso nuevo `business.setup`, solo del dueño, ADR 0142). La caja no cambia en este PR: guarda sus propios atajos y encabezado; que una caja nueva los baje del núcleo queda como pendiente.

### F4-03 · Planes y límites (módulo `plans`)
| Plan | Sucursales | Cajas | Personas | Productos | Módulos |
|---|---|---|---|---|---|
| Gratis (`free`) | 1 | 1 | 3 | 1,000 | recetas, lotes y series, compras |
| Básico (`basic`) | 1 | 3 | 10 | 10,000 | + facturación, promociones, reparaciones |
| Pro (`pro`) | 5 | 15 | 50 | sin límite | + contabilidad |
| Interno (`internal`) | sin límite | sin límite | sin límite | sin límite | todos |

- **Tabla `tenant_plan`** (una fila por negocio, RLS forzada). La migración V56 pone **Interno** a todo negocio que ya existe (en producción solo la tlapalería de la familia), y `StoreBootstrap` también lo pone a los que crea el operador. Un negocio sin fila se trata como Interno: la falla abre las acciones de administración, nunca cierra la venta.
- **Módulos efectivos** = los del plan ∩ los que eligió el asistente. `GET /plan` los devuelve junto con el uso y el catálogo; el panel apaga sus pantallas. El núcleo **no** rechaza todavía las llamadas de un módulo apagado: sin cobro (F4-04) no hay nada que proteger y apagar endpoints arriesga frenar algo de la caja. Se hará con F4-04.
- **Dónde se cuentan los límites** (`PlanLimits.requireRoomFor`, dentro de la transacción que agrega, con `SELECT … FOR UPDATE` sobre `tenant_plan` para que dos altas simultáneas no pasen las dos):
  - Sucursal: `POST /branches`.
  - Caja: `POST /registers/enrollment-codes` (cajas no revocadas + llaves vigentes sin usar).
  - Persona: `POST /users/invitations` (personas activas).
  - Producto: `POST /products` del panel y la importación de catálogo (si los nuevos no caben, se rechaza la importación completa antes de escribir).
- **Nunca se cuentan** en la sincronización (`/sync/push`, `/sync/pull`, el feed de sucursal), en la venta, en el alta de una caja con una llave ya emitida (`/registers/enroll`) ni en los productos que crea la caja sin internet: esos entran aunque el negocio esté arriba de su plan, y el panel lo muestra como «excedido».
- **Respuesta:** `402 plan_limit_reached` con `resource`, `limit`, `used` y `plan`; el panel dice «Tu plan Gratis permite 1 caja. Cambia de plan para agregar más.».
- **Cambiar de plan** llega con F4-04 (el cobro); mientras, lo cambia el operador con SQL.

### Migración V56
`tenant` gana `slug` (único, nulo en los negocios viejos), `rfc` y `business_type`; tablas `tenant_plan` y `tenant_setup` con `tenant_id` y RLS forzada; la política de búsqueda del *slug*; Interno para los negocios existentes.

## Consecuencias
- **Sin secretos ni variables nuevas:** reusa `SUPABASE_SECRET_KEY` (invitaciones), `SELF_INVOICE_SECRET` (reto) y `PANEL_CORE_API_URL`. Secret Manager sigue en 6 de 6.
- **Orden de despliegue:** núcleo con V56 antes que el panel. Con un núcleo viejo `/alta` responde «No pudimos comunicarnos con el sistema» y `/plan` no aparece.
- **El correo es la verificación:** hasta que la persona abre el enlace no tiene contraseña; un correo ajeno recibe una invitación que puede ignorar (la cuenta queda sin contraseña). Limpiar altas nunca confirmadas queda pendiente.
- **Dos *slugs*:** el de la tienda en línea (ADR 0155, `storefront_setting.slug`) es aparte; al encender la tienda conviene sugerir el del negocio.
- **Un robot con mucha CPU** puede pagar el reto; el límite total por hora acota el daño (correos y filas). Si un día abusan, se activa Turnstile para `/alta`, `/factura` y `/reparacion` a la vez.
- **`ProofOfWork` sigue en facturación:** el ADR 0137 decía moverlo con la tercera página pública; se deja para no tocar un módulo que otras sesiones editan, y `signup` depende de facturación solo para el reto.

## Alternativas descartadas
- **Registro público de Supabase y *hook* abierto a cuentas sin negocio:** debilita el ADR 0118 y abre la creación de cuentas a cualquiera.
- **Bloquear la venta al rebasar el plan o sin pagar:** rompe la regla de que la caja siempre vende.
- **Planes en una tabla editable:** cómodo, pero los límites dejan de estar en las pruebas y un cambio por error cambia el negocio de todos.
