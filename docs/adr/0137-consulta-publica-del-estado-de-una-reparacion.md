# ADR 0137: Consulta pública del estado de una reparación con folio y teléfono

Estado: Aceptada · Fecha: 2026-12-24 · Concreta F2-24 (RF-052). Se apoya en los ADR 0091 (portal de autofactura: reto de trabajo, política RLS de búsqueda y límites), 0130 (panel y portal en un solo Cloud Run), 0132 (folio y estados de una reparación) y 0135 (entrega y garantía).

## Contexto
El cliente que dejó un equipo en el taller quiere saber cómo va sin llamar a la tienda. La página es pública (sin inicio de sesión) y está en internet. El folio del comprobante (`TLAP-RC1-00001`, ADR 0132) **se puede adivinar**: es el prefijo del negocio más un contador. Una consulta que solo pidiera el folio dejaría a cualquiera recorrer todas las órdenes; y la orden guarda datos personales (nombre, teléfono, equipo, falla, notas) y dinero (presupuesto, anticipo, cobro). La página no debe filtrar nada de eso ni decir qué folios existen.

## Opciones
**Qué prueba que la orden es tuya**
1. **Solo el folio.** Se adivina en pocos intentos.
2. **Folio + últimos 4 dígitos del teléfono** (lo que anticipó el ADR 0132). Solo 10,000 combinaciones por folio: con el límite por folio aguanta, pero da poco margen si el límite falla.
3. **Folio + el teléfono completo**, comparando solo los dígitos y los últimos 10 (así `+52 55 1234 5678` y `5512345678` son el mismo). El cliente lo sabe de memoria y son 10^10 combinaciones.
4. **Un código aleatorio nuevo impreso en el comprobante.** Lo más seguro, pero cambia la caja, el comprobante y la sincronización, y los comprobantes ya impresos no lo traen.

**Protección contra robots**
1. **Cloudflare Turnstile.** Lo pedía la tarea «como en `/factura`», pero `/factura` **no** usa Turnstile (ADR 0091 lo descartó): usa un reto de trabajo propio. Turnstile solo protege hoy el inicio de sesión, y su llave secreta vive en Supabase, no en el panel ni en el núcleo. Verificar un *token* desde el núcleo exigiría poner esa llave en Secret Manager, que ya está en **6 de 6** versiones gratuitas (ADR 0130): la séptima cuesta, y además saca datos del visitante a un tercero.
2. **El mismo reto de trabajo (*proof-of-work*) del núcleo que usa `/factura`**, firmado con `SELF_INVOICE_SECRET` que ya existe: sin secreto nuevo y sin terceros. Más un campo trampa oculto.

**Cómo se sabe de qué negocio es, sin sesión**
1. **Una tabla que mapee el prefijo del folio a un negocio.** El prefijo lo cambia el dueño en Ajustes (ADR 0126) y no es único entre negocios; habría que sincronizarlo y validarlo.
2. **Una política RLS de solo lectura en `repair_order`, como la de `/factura`:** una transacción *sin negocio fijado* ve únicamente las órdenes cuyo folio puso en `app.repair_lookup_folio`. El teléfono decide entre las que tengan el mismo folio en negocios distintos; después el núcleo fija ese negocio y todo sigue con el aislamiento normal.
3. **Función `SECURITY DEFINER`.** Descartada por la misma razón que en el ADR 0091.

## Decisión
Opción 3 + 2 + 2.

### Núcleo (módulo `repairs`)
- **Migración V40:** política `repair_order_public_lookup` (`FOR SELECT`, solo cuando `current_tenant_id()` es nulo y el folio es el de `app.repair_lookup_folio`). No toca `repair_status_change` ni `repair_delivery`: esos se leen ya con el negocio fijado. No permite escribir; la política de aislamiento sigue protegiendo la escritura.
- **Endpoints**, `open` en la matriz (ADR 0042) y con `Cache-Control: no-store`:
  - `GET /public/repair-status/challenge`: el mismo reto de `/factura` (`ProofOfWork`, ahora parte de la API pública del módulo de facturación). Dura 5 minutos y sirve una vez.
  - `POST /public/repair-status/lookup` con `{"folio","phone","challenge","solution"}`.
- **Comparación del teléfono:** solo dígitos, de 10 a 15; se comparan los últimos 10 con `MessageDigest.isEqual` (tiempo constante) contra cada orden con ese folio, y contra un valor de relleno cuando no hay ninguna, para que el tiempo de respuesta no diga si el folio existe. Un teléfono que no puede serlo se compara igual y nunca coincide.
- **Sin enumeración:** un folio que no existe, un folio mal escrito, un teléfono equivocado y un folio con el mismo teléfono en dos negocios dan **la misma** respuesta: `404 repair_not_found`.
- **Límites (rate limiting):**
  - En el núcleo, **5 fallos por folio por hora**; después, hasta el teléfono correcto da `429 too_many_attempts`. Cuenta **todo** folio fallido, exista o no: si solo contaran los reales, el bloqueo mismo diría qué folios existen (en `/factura` el contador solo corre cuando el código existe; aquí no se copia eso). Además, 60 consultas por minuto en total (`repair-status.lookups-per-minute`).
  - En el panel, por IP del visitante (el núcleo no la ve): 20 retos y 10 consultas cada 10 minutos.
  - En memoria, suficiente para una instancia (ADR 0081); con varias instancias se mueven a Redis, igual que los de `/factura`.
- **Qué devuelve:** el folio, el estado actual, la fecha de recepción, la del último cambio, la lista de cambios (estado y fecha) y, si se entregó con garantía, su último día. **Nada más:** ni nombre, ni teléfono, ni equipo, ni falla, ni notas, ni presupuesto, anticipo o cobro. Los montos se quedan fuera a propósito: el que conozca el folio y el teléfono (un familiar, un vecino) no tiene por qué ver cuánto cuesta; el presupuesto se platica con la tienda (y con F2-21, por WhatsApp).
- El cuerpo de la petición no se escribe en los registros (`toString` oculto).

### Panel (`apps/web`)
- Página pública **`/reparacion`** en el mismo `pos-web` que `/factura` (ADR 0130), fuera del `proxy` de sesión. Acepta `?folio=` para un enlace o un QR futuro; el teléfono siempre se teclea.
- *Server Actions* que validan el formato antes de llamar al núcleo, aplican los límites por IP y rechazan el campo trampa con la misma respuesta que un teléfono equivocado.
- Muestra el estado en español (los mismos nombres de la caja), qué significa para el cliente y la fecha de cada paso, en la zona de la tienda.

### Sin secretos ni variables nuevas
- Reusa `SELF_INVOICE_SECRET` y `PANEL_CORE_API_URL`. Secret Manager sigue en 6 de 6; la guía de despliegue no cambia de pasos.

## Consecuencias
- **Bloqueo por folio:** alguien que conozca un folio ajeno puede bloquearlo una hora con 5 intentos; el cliente verdadero espera o llama a la tienda. Es el mismo trato que el código de `/factura` y es preferible a dejar adivinar teléfonos.
- **Teléfono mal capturado:** como la orden es de solo agregar (ADR 0132), si la tienda escribió mal el teléfono el cliente no puede consultar hasta que se pueda editar (F2-20).
- **Un robot con mucha CPU** puede pagar el reto; el reto solo encarece el abuso. Las defensas principales son el teléfono completo y los límites.
- **`ProofOfWork` sale del paquete interno de facturación** a su API pública: el módulo de reparaciones depende de facturación solo para el reto. Si llega una tercera página pública, el reto se mueve a un paquete compartido (como `ratelimit`) con su propia configuración.
- **Orden de despliegue:** el núcleo con V40 antes que el panel; con un núcleo viejo la página responde «No pudimos comunicarnos con el sistema».
- **V39 antes que V40:** la V39 es del margen mínimo del dueño (F5-21, ADR 0136, PR #213). Flyway no aplica una versión menor que la última aplicada, así que este cambio se fusiona después de ese.

## Alternativas descartadas
- **Turnstile:** ver arriba (no es lo que usa `/factura`, pide un secreto más y manda datos fuera). Si un día se activa para `/factura`, se activa para las dos a la vez.
- **Mostrar el presupuesto o el equipo:** útil, pero es justo lo que un tercero con el folio y el teléfono no debe ver.
- **Mandar un código por SMS o WhatsApp:** mejor prueba de identidad, pero cuesta por mensaje y depende de F2-20.
