# ADR 0129: El esquema `public` queda cerrado al Data API de Supabase

Estado: Aceptada · Fecha: 2026-12-24 · Concreta SEC-01. Completa el ADR 0004 (RLS por negocio) y el 0081 (Supabase Free); no cambia el 0035 (rol `pos_app`) ni el 0119 (`pos_analytics`).

## Contexto
El 20 de diciembre de 2026 Supabase avisó por correo de un problema **crítico** en el proyecto `pos-saas`: `rls_disabled_in_public` («Table publicly accessible»).

- **Qué tablas:** dos tablas de `public` no tenían RLS: `flyway_schema_history` y `event_publication`, la bandeja de salida de Spring Modulith, que guarda eventos de negocio serializados.
- **Por qué quedaban expuestas:** en Supabase, los roles `anon`, `authenticated` y `service_role` reciben todos los privilegios sobre las tablas nuevas de `public`. El Data API (PostgREST) publica `public` con la llave publicable, que no es secreta. Con la URL del proyecto, cualquiera podía leer, cambiar o borrar esas dos tablas.
- **Las demás tablas:** tienen RLS forzada con política por negocio, así que por el Data API no se veía ninguna de sus filas.
- **Quién usa el Data API:** nadie en este sistema. La caja y el panel hablan con el núcleo, y Supabase Auth corre como `supabase_auth_admin`.

## Opciones
1. **Defensa en profundidad (*defense in depth*: varias capas, cada una suficiente por sí sola):** apagar el Data API, quitar los permisos de los roles del API y poner RLS en las dos tablas.
2. **Solo RLS en las dos tablas.** Resuelve el aviso, pero deja los permisos de los roles del API, listos para la próxima tabla que alguien olvide proteger.
3. **Solo apagar el Data API.** Depende de un ajuste del tablero que Terraform no controla del todo. Un error de configuración volvería a exponer todo.

## Decisión
Opción 1:

- **Migración V36** (`close_public_schema_to_supabase_api_roles`) y `afterMigrate.sql`:
  - **`event_publication`:** RLS activada y forzada, con una sola política `TO pos_app` que deja todo (`USING (true)`). El relevo de Modulith trabaja para todos los negocios a la vez, así que la política nombra el rol en vez de un negocio.
  - **`flyway_schema_history`:** RLS activada, sin forzar y sin política. Solo la ve su dueño, el rol de migración que la creó, más los roles con `BYPASSRLS` (`postgres` en Supabase, que también hace los respaldos). Va en el *callback* `afterMigrate.sql` (script que Flyway corre al terminar cada `migrate`) y no en V36, porque Flyway bloquea esa tabla mientras corre una migración y el `ALTER TABLE` se quedaba esperando para siempre. Es idempotente (correrlo otra vez no cambia nada), y el Deploy lo toma solo porque monta la misma carpeta.
  - **Permisos del API:** `REVOKE ALL` de tablas, secuencias, funciones y del esquema `public` para `anon`, `authenticated` y `service_role`. `ALTER DEFAULT PRIVILEGES` hace lo mismo para lo que creen después el rol de migración y `postgres`.
  - **Sin esos roles:** cada paso revisa `pg_roles` antes, porque PostgreSQL local y el de CI no tienen esos roles.
  - **Lo que no cambia:** `custom_access_token_hook` y `auth_identity` siguen siendo de `supabase_auth_admin` (V32), y `pos_analytics` (V33) no cambia.
- **Terraform:** `supabase_settings.auth` declara además `api.db_schema = "pg_pgrst_no_exposed_schemas"`.
  - El proveedor no tiene el interruptor «Enable Data API».
  - Ese es el esquema de relleno que el mismo tablero escribe cuando el interruptor está apagado. Como no existe, PostgREST no publica ninguna tabla.
  - Se agrega al recurso que ya existe porque el proveedor identifica los ajustes por el id del proyecto: dos recursos `supabase_settings` del mismo proyecto se pisarían.
- **Pruebas:**
  - **`RowLevelSecurityCoverageTest`:**
    - Exige RLS en **todas** las tablas de `public`, sin excepciones.
    - Revisa aparte las dos tablas de infraestructura: la bandeja forzada y con política solo para `pos_app`; el historial sin política y del rol de migración.
  - **`SupabaseApiRolesTest`** levanta un PostgreSQL como uno de Supabase recién creado y corre todas las migraciones. Comprueba que:
    - los roles del API no tienen privilegios sobre ningún objeto de `public`, ni sobre una tabla creada después;
    - `anon` recibe `permission denied`;
    - `pos_app`, `supabase_auth_admin` y `pos_analytics` conservan su acceso.

## Consecuencias
- **El Data API queda sin uso posible:** las llaves de Supabase solo sirven para Supabase Auth. Si un día se quisiera el Data API, haría falta un esquema propio (`api`) con permisos explícitos y un ADR nuevo.
- **Una tabla nueva sin RLS rompe CI**, aunque sea de infraestructura.
- **Respaldos:** `restore-backup.sh` sigue creando sin login los roles que nombren los permisos del respaldo. Tras V36 ya casi no hay permisos para `anon` ni `authenticated`.
- **Al desplegar:** el Deploy del núcleo corre V36 y espera la aprobación del dueño. El `terraform apply` del dueño deja el Data API apagado también en el estado de Terraform.
- **Pendiente de confirmar con el proyecto real:** que el valor que escribe el tablero sea exactamente `pg_pgrst_no_exposed_schemas`. Si `terraform plan` muestra otro, gana el de Terraform, que igual apunta a un esquema que no existe.
