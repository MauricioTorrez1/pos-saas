# Cómo actualizar la caja de la tienda

Lista para el dueño. Toma unos 10 minutos. Hazla con la tienda cerrada o en un momento sin clientes.

## Antes de actualizar
1. **Haz el corte de caja** del día (F3 → corte). Si queda una venta a medias, cóbrala o cancélala antes.
2. **Haz un respaldo a la USB:** F1 (Administración) → **F7** (respaldar ahora). Espera el aviso de que terminó. Si nunca configuraste los respaldos, primero F6. Guarda la contraseña de los respaldos donde siempre.
3. **Cierra la caja** con «Salir» (F6 o la tecla que tengas) y revisa que ya no esté abierta: en la barra de tareas no debe aparecer «Caja». Si aparece, clic derecho → «Cerrar ventana».
4. **Guarda el instalador que tienes ahora** (por ejemplo `Caja Setup 0.2.11.exe`) en la USB. Es el que usarías para regresar.

## Actualizar
1. Copia `Caja Setup <versión nueva>.exe` de la USB al escritorio y ábrelo. Si Windows dice «Windows protegió su PC», oprime **Más información** y **Ejecutar de todas formas**.
2. Se instala solo, sin preguntar nada, y no pide administrador. Tus datos no se tocan.
3. Al terminar, el instalador abre **Caja** solo. Si no se abrió, ábrela **una sola vez** y espera: la primera vez tarda unos segundos más porque guarda una copia de la base y luego la pone al día. Desde 0.2.35, si le das doble clic otra vez, solo se trae al frente la caja que ya está abierta.
4. Entra con tu PIN como siempre. Tus usuarios, PIN, productos, proveedores y ajustes deben estar igual.

## Revisa que todo cuadre (5 minutos)
1. **F11 «Resumen»**, día de ayer y la semana pasada: las ventas, devoluciones y el neto deben ser los mismos que veías antes.
2. **F9 en la caja, «Cortes anteriores»:** abre el último corte; el efectivo esperado, lo contado y el sobrante o faltante deben ser los de ese día.
3. **Busca tres productos** que conozcas (por nombre y escaneando su código): precio y existencia iguales.
4. **Imprime un ticket de prueba** (reimprimir la última venta) para ver que la impresora y el diseño del ticket siguen igual.
5. Si la caja ya estaba conectada a la nube, **F1 → F10 «Conectar a la nube»** debe seguir diciendo «Conectada»: la credencial cifrada vive en la misma carpeta de datos y la actualización no la toca. Si dice «Sin conexión», pide un código nuevo (paso 14 de `docs/despliegue-en-la-nube.md`).
6. Revisa que tus teclas de siempre hagan lo mismo. Las pantallas nuevas (Clientes, Apartados, Por cobrar, Club, Cotizaciones) tienen su tecla en Ajustes → Teclas; si alguna chocaba con una tuya, la caja le dio otra libre y la tuya se quedó como estaba.

## Dónde quedó la copia de antes
En la carpeta de datos de la caja: escribe `%APPDATA%\@pos-saas\pos` en la barra de direcciones del Explorador de archivos. Ahí está `pos.db` (la base) y, al lado, la copia de antes de actualizar:

`pos.before-update-<fecha>-schema23-app<versión nueva>.db`

`schema23` quiere decir que es la base como la dejó la 0.2.11. La caja guarda las tres copias más recientes y borra las más viejas sola. **No borres `pos.db`** ni muevas la carpeta.

## Si algo se ve mal: regresar a la versión anterior
Reinstalar la versión anterior **no basta**: la caja vieja no abre una base que ya se actualizó (dice «La caja no pudo abrir su base de datos»), justamente para no dañarla. Hay que regresar también la copia:

1. Anota qué se ve mal (pantalla, cifra, producto) y toma una foto. Mándala a soporte.
2. Cierra la caja.
3. Abre `%APPDATA%\@pos-saas\pos`. Renombra `pos.db` a `pos.db.nueva` (y, si existen, `pos.db-wal` a `pos.db-wal.nueva` y `pos.db-shm` a `pos.db-shm.nueva`). No los borres.
4. Copia la copia `pos.before-update-…-schema23-….db` y renombra la copia a `pos.db`.
5. Ejecuta el instalador anterior que guardaste (`Caja Setup 0.2.11.exe`) y abre la caja.
6. Revisa F11 y el último corte. **Las ventas que hiciste con la versión nueva no están en esa copia:** captúralas otra vez o espera a que soporte las pase de `pos.db.nueva`.

Si la caja no abre después de actualizar (aparece «La caja no pudo abrir su base de datos»), no reintentes muchas veces: toma foto del mensaje y avisa a soporte. La base no se cambia cuando falla: cada paso de la actualización se guarda completo o no se guarda.

## Para quien hace el instalador
- Antes de publicar una versión: `corepack pnpm --filter @pos-saas/pos test` debe pasar, incluida `upgrade-from-field.test.ts`, que actualiza bases como las de 0.2.11, 0.2.15 y 0.2.24 y compara cada fila y cifra ([ADR 0105](adr/0105-actualizar-la-caja-sin-perder-datos.md)).
- Al publicar, agrega la huella de las migraciones nuevas a `apps/pos/src/main/local-store/shipped-migrations.test.ts`.
