# ADR 0118: Detalles de Supabase Auth en producción: configuración en Terraform, hook del token y validación en el núcleo

Estado: Aceptada (modo automático) · Fecha: 2026-12-21 · Completa el [ADR 0115](0115-inicio-de-sesion-en-produccion-con-supabase-auth.md) sin cambiar su decisión. Cubre AUTH-01, AUTH-02 y AUTH-03.

## Contexto
El ADR 0115 eligió Supabase Auth y dejó la configuración, el hook y la validación como tareas. Al implementarlas aparecieron detalles que el ADR no fijaba: qué se puede declarar con el proveedor de Terraform, qué hacer con lo que todavía no existe (el panel en la nube, el dominio del remitente) y cómo convive el emisor nuevo con Keycloak hasta AUTH-06. Cada punto se decidió con la opción recomendada, como pide el modo automático.

## AUTH-01 · Configuración con Terraform

### Lo que dice la documentación (consultada el 2026-12-21)
- El proveedor `supabase/supabase` (1.11.1 en el lock; la última es 1.12.1) tiene `supabase_settings`, cuyo atributo `auth` es un JSON con los mismos campos que `PATCH /v1/projects/{ref}/config/auth` de la Management API. **No tiene un recurso para las llaves de firma.**
- Las llaves se manejan con `POST /v1/projects/{ref}/config/auth/signing-keys` (`algorithm` = `ES256`, nace en `standby`) y `PATCH .../signing-keys/{id}` (`status` = `in_use`). Los cambios de estado se frenan unos 5 minutos.
- `password_required_characters` acepta cuatro valores exactos. El más fuerte exige minúsculas, mayúsculas, dígitos **y símbolos**.
- La revisión contra contraseñas filtradas (`password_hibp_enabled`) es solo de Pro.

### Decisiones
1. **Contraseñas con símbolos.** El ADR 0115 pedía minúsculas, mayúsculas y dígitos. Se usa el valor más fuerte, que también exige un símbolo, porque cuesta lo mismo y la familia guarda la contraseña en el teléfono. La revisión contra filtradas sigue siendo del panel (AUTH-05).
2. **La llave ES256 se activa con un script, no con Terraform.** Alternativas: `terraform_data` con `local-exec` (corre `curl` en la PC del dueño, sin estado real y frágil en Windows) o el dashboard a mano (sin registro de qué se hizo). Se eligió `infra/terraform/scripts/Enable-SupabaseEs256Key.ps1`: idempotente, lee el mismo `SUPABASE_ACCESS_TOKEN` que Terraform, nunca lo imprime ni lo guarda, y si Supabase frena el cambio pide repetirlo en 5 minutos. Primero importa el secreto viejo (HS256) como llave, para que los tokens ya emitidos sigan valiendo, y después pone la ES256 en uso. No espera los 20 minutos de caché del JWKS porque todavía nadie valida tokens de Supabase; en una rotación futura sí hay que esperarlos.
3. **SMTP de Resend opcional hasta que exista el dominio.** Si faltan `TF_VAR_resend_smtp_api_key` o `auth_email_sender`, Supabase sigue con su correo integrado, que basta mientras no haya invitaciones (AUTH-05). La llave es una variable `sensitive` que solo llega por el entorno; pasa por el estado de Terraform, igual que las contraseñas de la base, y por eso el estado sigue fuera de Git y en un bucket privado. Como el JSON completo queda marcado como sensible, el `plan` muestra `(sensitive value)` en vez del detalle una vez puesta la llave.
4. **Turnstile queda pendiente para AUTH-04.** Crear el widget es gratis y no exige un dominio propio en Cloudflare (se le escriben los nombres de host, y `localhost` sirve para probar), pero no hay a dónde apuntarlo: el panel no está en la nube. Además, con el CAPTCHA encendido Supabase rechaza todo inicio de sesión que no traiga un token de Turnstile, y el panel todavía no lo manda. Por eso `supabase_auth.tf` lo enciende solo cuando existe `TF_VAR_turnstile_secret_key`, y AUTH-04 crea el widget con el host del panel.
5. **Redirecciones:** `http://localhost:3000/**` siempre, y `<panel_url>/**` cuando se ponga la variable `panel_url` (solo `https://` y sin ruta, validado). `site_url` es el panel en la nube o, mientras no exista, el local.
6. **El hook no se enciende en AUTH-01.** Encenderlo antes de que exista la función haría fallar todo inicio de sesión. Lo enciende AUTH-02, después de que el Deploy cree la función.

## Consecuencias
- Toda la configuración de Auth vive en `supabase_auth.tf`, salvo la llave de firma (script) y las tres cosas que esperan al panel: `panel_url`, el SMTP y Turnstile.
- Si el proveedor agrega un recurso para las llaves de firma, el script se cambia por ese recurso con un `import`.
- Nada de esto se probó contra un proyecto real: no había credenciales en el entorno. Se comprobaron `terraform fmt` y `terraform validate`; el `plan` y el `apply` los corre el dueño (paso 15 de `docs/despliegue-en-la-nube.md`).
