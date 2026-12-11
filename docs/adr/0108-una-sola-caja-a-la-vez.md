# ADR 0108: Una sola caja abierta a la vez

Estado: Aceptada · Fecha: 2026-12-11 · Corrige un caso que no cubría el ADR 0105 (actualizar sin perder datos).

## Contexto
Al instalar 0.2.34 en la tienda (esquema 27) salió «La caja no pudo abrir su base de datos — Migration 32 (create_customers) failed and was undone». Con una copia de la carpeta de datos se vio que la base **sí quedó completa** en el esquema 39, íntegra, con las mismas 416 ventas que la copia previa. Había dos copias `pos.before-update-…` con 4 segundos de diferencia: la caja arrancó dos veces casi juntas (el instalador la abre al terminar y el dueño dio doble clic en el acceso directo). Las dos migraron la misma base a la vez: una terminó y la otra chocó en la migración 32 y mostró el error. La caja no tenía candado de una sola instancia, y el mensaje solo mostraba el envoltorio, no la causa.

## Decisión
- Al arrancar, la caja pide `app.requestSingleInstanceLock()` antes de abrir la base. Si otra caja ya corre en la misma carpeta de datos, la nueva trae al frente la ventana existente (restaurada si estaba minimizada) y se cierra sin tocar nada.
- El mensaje de error de arranque muestra también cada causa (`Causa: …`), para que soporte vea el motivo real.
- La lógica está en `startup-guard.ts`, con pruebas que no necesitan Electron. Las pruebas Playwright siguen corriendo en paralelo porque cada una usa su propia carpeta de datos, y el candado es por carpeta.

## Alternativas descartadas
- **Un candado propio en un archivo junto a `pos.db`:** repite lo que Electron ya hace y deja candados huérfanos si la caja se cae.
- **Reintentar la migración si la base está ocupada:** escondería el problema de fondo, que dos cajas escriben la misma base.

## Consecuencias
- Abrir la caja dos veces ya no produce errores: la segunda solo enfoca la primera.
- Las copias previas a la actualización ya no se duplican por un doble arranque.
