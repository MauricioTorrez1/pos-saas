# ADR 0117: Conectar la caja al núcleo con un QR y una clave corta de un solo uso

Estado: Aceptada · Fecha: 2026-12-19 · Concreta E1-82. Modifica el código de enrolamiento del ADR 0043 y se apoya en los ADR 0035, 0054, 0081, 0091 y 0115.

## Contexto
El núcleo ya corre en Cloud Run con la base en Supabase (ADR 0081), pero la caja de la tienda solo sincroniza si arranca con las variables `POS_SYNC_URL` y `POS_DEVICE_TOKEN`, y la base de producción no tiene negocio, sucursal ni caja. El ADR 0043 dejó un código de enrolamiento de 16 caracteres (80 bits) que la caja canjea por la credencial de dispositivo del ADR 0054, pero:

- Teclear `7K2M-XQ4R-9PTA-3VBD` en una caja es lento y propenso a errores. El dueño decidió un **QR más una clave corta** como `K7M4-Q2XP`, de un solo uso y que caduque en unos 15 minutos. Un código impreso permanente (llavero) se descartó por seguridad.
- El canje pedía el `tenantId` del negocio, que una persona no puede teclear.
- Para emitir un código hace falta una sesión de dueño, y producción todavía no tiene inicio de sesión (el ADR 0115 elige Supabase Auth, pero aún no está construido).
- El ADR 0043 dejó anotado que no había límite de intentos contra `POST /registers/enroll`. Con 80 bits no importaba; con una clave corta sí.

## Opciones
**Formato de la clave**
1. **8 caracteres del alfabeto Crockford sin I, L, O ni U** (`XXXX-XXXX`, 40 bits), con límite de intentos.
2. **Seguir con 16 caracteres.** Seguro sin límite de intentos, pero es justo lo que el dueño no quiere teclear.
3. **6 dígitos**, como un código de verificación. Solo 20 bits: con un límite de intentos alcanza, pero un atacante con muchas IP tiene probabilidades reales.

**Cómo encuentra el núcleo el negocio de una clave tecleada**
1. **Una política de RLS solo de lectura** que, sin negocio fijado, deja ver la fila cuyo hash la transacción puso en `app.enrollment_code_hash`, igual que el portal de autofactura (ADR 0091). Quien pregunta ya demostró conocer la clave, así que no aprende nada nuevo.
2. **Meter el negocio en la clave o en el QR.** El QR podría llevarlo, pero la clave tecleada no.
3. **Una función `SECURITY DEFINER` o una tabla global sin RLS.** El ADR 0054 ya descartó la primera por frágil, y la segunda rompe la regla de `tenant_id` y RLS en toda tabla de negocio.

**Límite de intentos**
1. **En memoria del núcleo, por IP y global**, con ventanas fijas de 15 minutos, como el portal de autofactura (ADR 0091).
2. **En una tabla de PostgreSQL.** Sobrevive reinicios y varias instancias, pero sería una tabla sin negocio (el intento todavía no tiene uno) y una escritura por cada intento malo.
3. **En Redis o en la puerta de entrada.** No existen en producción todavía.

**Cómo se crean el negocio, la sucursal y la caja mientras no hay inicio de sesión**
1. **Un comando de operador que corre en la PC del dueño** con la credencial del migrador, que ya usa para Flyway (despliegue, paso 8), tomada de `terraform output` y pasada en variables de entorno, conectándose por el pooler de Supabase. Corre dentro de la imagen del núcleo, que ya trae el driver y la lógica.
2. **Un Cloud Run job.** No deja la credencial en la PC, pero la clave quedaría escrita en Cloud Logging, y cada ejecución es un despliegue más que mantener.
3. **Un endpoint del núcleo protegido con un token de arranque en el entorno.** Deja abierta para siempre una puerta extra en producción, para algo que se usa una vez.

## Decisión
- **Opción 1 en las cuatro preguntas.**
- **Clave:** 8 caracteres al azar (`SecureRandom`) del alfabeto `0123456789ABCDEFGHJKMNPQRSTVWXYZ`, mostrada como `K7M4-Q2XP`. Al canjear se aceptan minúsculas, espacios y guiones. Dura **15 minutos**, sirve **una vez** y solo se guarda su SHA-256. El hash ahora es **único en toda la base** (índice `enrollment_code_hash_unique`), no por negocio, para que una clave tecleada señale una sola fila; si al emitir sale repetida, se genera otra.
- **QR:** contiene `<dirección del núcleo>#<clave>`, por ejemplo `https://pos-core-123.us-east1.run.app#K7M4-Q2XP`. La clave va después de `#` (el fragmento) porque un navegador nunca envía el fragmento al servidor, así que no queda en ningún log si alguien abre el QR con el teléfono. Un lector 2D de los que teclean lo leído escribe ese texto en el campo de la caja; la caja separa la dirección y la clave. Si la distribución del teclado cambió `:` o `/`, la caja aún toma la clave del final y pide la dirección. Un lector 1D no lee QR, así que **teclear la clave siempre funciona**.
- **Canje:** `POST /registers/enroll` recibe `{ code, requestId }`, sin `tenantId`. El núcleo busca la fila con la política `enrollment_code_lookup` (solo `SELECT`, solo sin negocio fijado, solo el hash que puso la propia transacción) y después fija ese negocio y sigue con el aislamiento normal. Gasta la clave con el mismo `UPDATE ... RETURNING` del ADR 0043. Clave desconocida, usada o caducada dan la misma respuesta 400.
- **Reintento idempotente:** la caja manda un `requestId` (UUIDv7) que el núcleo guarda al gastar la clave. Si la respuesta se perdió en la red y la caja repite **la misma clave con el mismo `requestId`** dentro de los 15 minutos siguientes, el núcleo no falla: emite un token nuevo para la misma caja (el anterior, que nunca llegó, deja de servir) y responde igual. Otro `requestId` con la clave gastada es un intento fallido más.
- **Límite de intentos:** cada clave mal escrita o desconocida cuenta un intento para su IP y otro para el total. Con **10 fallos por IP** o **50 fallos en total** en una ventana de 15 minutos, el canje responde **429** con `Retry-After`, aunque la clave sea correcta. Con 50 intentos cada 15 minutos (y hasta 5 instancias, ADR 0081), la probabilidad de adivinar una clave viva es menor a 1 en 4 mil millones por ventana. El clasificador de intentos (`AttemptLimiter`) se movió a `io.github.mauriciotorrez1.pos.ratelimit` para que lo compartan el portal de autofactura y el enrolamiento.
- **Volver a conectar una caja que ya existe:** `enrollment_code` gana `target_register_id`. Si la clave apunta a una caja existente, canjearla no crea otra: reemplaza el hash del token de esa caja (el token anterior deja de servir), quita una revocación previa y anota `register.reenrolled`. Así sirve para reinstalar la caja o cambiar de computadora sin perder su id ni su historia.
- **Emitida por el operador:** `created_by` acepta nulo, que significa «emitida por el comando de operador». La bitácora lo anota con `actor_id` nulo y `issued_by: operator`.
- **Comando de operador** (`StoreBootstrapCommand`, dentro de la imagen del núcleo): el dueño construye la imagen desde `main` y la corre con `docker run`, pasando la contraseña del migrador **solo en una variable de entorno** (`BOOTSTRAP_DB_PASSWORD`, leída de `terraform output`), nunca como argumento ni en un archivo. En **una transacción** crea, si faltan, el negocio «Tlapalería», la sucursal `MATRIZ` y la caja `C1`, y emite una clave para esa caja. Imprime el QR en la terminal con bloques de texto, lo guarda también como PNG si se le pide, y muestra la clave y la hora en que caduca. Si el rol no puede ver todos los negocios (no es el migrador) se niega, para no duplicar el negocio. Correrlo otra vez no duplica nada: solo emite una clave nueva.
- **La caja (Administración → «Conectar a la nube», F10):** solo el dueño, como todo el menú de Administración. Acepta el texto del QR o la clave tecleada y la dirección del núcleo (que el QR llena sola y la caja recuerda). Al conectar:
  - guarda la credencial, la dirección y el id de la caja **cifrados con `safeStorage` de Electron** (DPAPI de Windows) en `cloud-link.bin`, nunca en texto plano ni en la base;
  - toma como `register_id` el que dio el núcleo y reinicia el cursor de descargas, para empezar limpio con ese núcleo;
  - arranca la sincronización sin variables de entorno.
  
  La pantalla muestra si está conectada, la última sincronización buena, el último error y cuántas operaciones esperan en el outbox. **«Desconectar»** detiene la sincronización y borra la credencial de la caja; las ventas siguen en el outbox. `POS_SYNC_URL` y `POS_DEVICE_TOKEN` siguen ganando sobre lo guardado, para desarrollo y pruebas, y entonces la pantalla solo informa.
- **El negocio local no cambia:** la caja sigue usando su `LOCAL_TENANT_ID` en SQLite. El negocio real viaja dentro del token del ADR 0054, que es lo único que el núcleo lee. Reescribir todas las filas locales con otro id no aporta nada y arriesga la base de la tienda.
- **Migración V31** en el núcleo. La caja no necesita migración: guarda lo que no es secreto en `register_setting`.

## Consecuencias
- **Vender en efectivo sin internet no cambia.** Conectar, desconectar o un núcleo caído solo afectan los ciclos de sincronización, que ya corren aparte de la venta (ADR 0040).
- **La primera conexión sube todo el outbox acumulado** desde que se instaló la caja. Es lo esperado: el núcleo ignora duplicados por `op_id` y manda a cuarentena lo que no entienda (ADR 0055).
- **Un ataque puede bloquear el enrolamiento por 15 minutos** con claves falsas (el límite global). Enrolar es raro y el dueño puede emitir otra clave después; es preferible a abrir la puerta a adivinar.
- **El límite vive en memoria:** un reinicio del núcleo perdona intentos, y cada instancia cuenta los suyos. Con la clave de 15 minutos y el tope de 5 instancias, el riesgo sigue siendo despreciable; si el núcleo crece, el límite pasa a Redis o a la puerta de entrada, como ya anotaron los ADR 0043 y 0054.
- **La IP sale de `X-Forwarded-For`**, que un cliente puede falsear en parte. Por eso el límite global es la defensa real; el de IP solo evita que una persona torpe bloquee a todas.
- **Quien copie la base podría probar las 2^40 claves contra un hash** en minutos. Solo sirve mientras la clave vive (15 minutos), y quien tiene la base ya tiene todo; por eso basta SHA-256 y no se agrega pimienta.
- **«Desconectar» es local:** el núcleo no se entera, porque la caja no tiene sesión de dueño. La credencial vieja deja de servir en cuanto se vuelve a enrolar esa caja (el token se reemplaza), o con `POST /registers/{id}/revoke` cuando exista el panel.
- **La credencial del migrador pasa por la PC del dueño**, como ya pasa al migrar. El comando no la guarda ni la imprime, y la guía la borra del entorno al terminar. Cuando el panel tenga inicio de sesión (ADR 0115), «Agregar caja» llamará a `POST /registers/enrollment-codes` y el comando quedará para emergencias.
- **Los hashes de PIN que manda el canje no se usan todavía en la caja:** la caja sigue con sus usuarios y PIN locales (ADR 0029), como dejó pendiente el ADR 0043.
- **Las pruebas de la caja con Electron real solo corren completas en Windows**, porque `safeStorage` necesita el cifrado del sistema; en Linux la prueba revisa la pantalla y el rechazo de claves malas, y Vitest cubre el almacén con un cifrador falso.
