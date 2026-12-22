# Recuperar el acceso cuando se pierde el segundo factor

Guía para el dueño (y para quien administra el proyecto de Supabase) cuando alguien pierde el teléfono con su app de autenticación (TOTP, *Time-based One-Time Password*, el código de 6 dígitos que cambia cada 30 segundos). Decisión en el [ADR 0125](adr/0125-supabase-auth-local-respaldo-y-retiro-de-keycloak.md), sección AUTH-07.

## Antes de que pase: prevenir
- **Dos factores por persona.** Supabase deja hasta 10. Al dar de alta el TOTP, registra el mismo código en dos aparatos (tu teléfono y el de un familiar de confianza, o una app de escritorio) o da de alta un segundo factor. Perder uno ya no te deja fuera.
- **Dos dueños.** Si hay otra persona con rol `owner` en el negocio, ella puede seguir operando el panel mientras se recupera el acceso.
- **La caja no depende de esto.** La caja vende y sincroniza con su credencial de dispositivo y el PIN local: perder el TOTP nunca detiene la venta.

## Si se pierde: el procedimiento
Quitar un factor es la operación más delicada del sistema, porque abre la puerta a quien solo tenga la contraseña. Por eso tiene tres reglas:

1. **La identidad se confirma en persona** (o por videollamada en la que se vea a la persona y su identificación). Nunca solo por correo, WhatsApp o una llamada: esos canales se suplantan. Un mensaje que diga «soy el dueño, quítame el factor, es urgente» es exactamente lo que haría un atacante.
2. **Lo hace solo quien administra el proyecto de Supabase** (hoy, Mauricio), desde su PC, con la llave secreta del proyecto. La llave **nunca** se manda por chat ni se guarda en un archivo.
3. **Se deja constancia**: Supabase anota el cambio en su bitácora (`auth.audit_log_entries`), y además se escribe en una libreta o documento quién pidió, quién confirmó, fecha y hora.

### Paso 1 · Si el teléfono fue robado
Si cabe la posibilidad de que alguien tenga el teléfono **y** la contraseña (por ejemplo, guardada en el mismo teléfono), primero cambia la contraseña: en el panel, «¿Olvidaste tu contraseña?» envía un correo de restablecimiento (AUTH-04). Así el factor robado ya no sirve de nada, porque le falta la contraseña nueva.

### Paso 2 · Quitar el factor perdido
En la PC del administrador, desde la carpeta del repositorio. La dirección es la de tu proyecto (`https://<ref>.supabase.co/auth/v1`, donde `<ref>` es `vars.SUPABASE_PROJECT_REF`), y la llave secreta está en el Dashboard de Supabase > Project Settings > **API Keys** > *Secret keys* (o la llave `service_role` heredada). El script la pide sin mostrarla:

```powershell
$env:SUPABASE_AUTH_URL = "https://<ref>.supabase.co/auth/v1"; bash scripts/remove-totp-factor.sh dueno@ejemplo.com
```

El script busca la cuenta, enseña sus factores (nombre, estado y fecha de alta, nunca el secreto) y pide escribir el correo otra vez para confirmar. Al terminar:

```powershell
Remove-Item Env:SUPABASE_AUTH_URL
```

Lo que pasa después, comprobado con la imagen real de Supabase Auth:
- Las sesiones abiertas de esa persona **bajan a `aal1`** (solo contraseña) en su siguiente renovación, a más tardar en 10 minutos. El núcleo responde `403 mfa_required` a un dueño en `aal1`, así que nadie usa el panel como dueño con el factor viejo.
- La persona entra con su contraseña y el panel la lleva a dar de alta un factor nuevo antes de dejarla trabajar (AUTH-04).

### Paso 3 · Cerrar las demás sesiones
Ya con el factor nuevo, la persona usa «Cerrar sesión en todos los dispositivos» del panel (AUTH-04, `scope=global`), para cerrar cualquier sesión que hubiera quedado en el teléfono perdido.

## Si el que perdió el factor es el único administrador
El administrador de Supabase entra al Dashboard con **su propia** cuenta de Supabase (otra contraseña y otro segundo factor, los de supabase.com), así que no queda fuera por perder el TOTP del panel. Guarda los códigos de recuperación de supabase.com en el gestor de contraseñas y en la USB de la tienda, junto a la llave de los respaldos (paso 10 de [despliegue-en-la-nube.md](despliegue-en-la-nube.md)).

## En local
Con el perfil `core` de Compose el mismo script usa la llave `SUPABASE_SERVICE_ROLE_KEY` de tu `.env` y no pide nada:

```bash
bash scripts/remove-totp-factor.sh owner@pos.localhost
```
