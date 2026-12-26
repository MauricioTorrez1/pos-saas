# ADR 0145: Panel de promociones con el evaluador compartido en un paquete

Estado: Aceptada · Fecha: 2026-12-25 · Concreta F3-16. Se apoya en los ADR 0011 (dinero en enteros), 0130 (imagen del panel en Cloud Run), 0141 (modelo y evaluadores de promociones) y 0144 (versión 2 y promociones en caja).

## Contexto
El dueño debe crear, editar, pausar, reanudar y archivar promociones sin ver JSON, y ver mientras escribe cuánto costaría un producto con la regla. El cálculo correcto ya existe: `evaluatePromotions`, gemelo del evaluador de Java (ADR 0141). Pero vivía en `apps/pos/src/shared/promotions`, y la imagen del panel (ADR 0130) no copia `apps/pos`. Además Turbopack, que compila el panel, no traduce los imports `./x.js` a `./x.ts` que usaba `packages/money`.

El núcleo ya ofrece `GET`/`POST /promotions/rules` y `PUT`/`DELETE /promotions/rules/{id}`, solo para el dueño, con la revisión para cambios y un 422 con el código compartido. No tiene un `GET` de una sola regla ni campo de pausa aparte: la pausa es `active: false`.

## Opciones
**Dónde corre la vista previa**
1. **Copiar el evaluador al panel.** Sería un tercer gemelo que los casos compartidos no vigilan desde el panel.
2. **Pedirle el cálculo al núcleo.** Un endpoint nuevo y una llamada por cada tecla.
3. **Mover el evaluador a un paquete del *workspace*, `@pos-saas/promotions`**, que importan la caja y el panel. El mismo código, sin red, y los 66 casos compartidos corren en el paquete.

**Qué es pausar y archivar**
1. Campos nuevos en el núcleo.
2. **Usar lo que ya hay:** pausar y reanudar es un `PUT` con `active` cambiado sobre la revisión que mostró la lista; archivar es el `DELETE` (borrado lógico).

## Decisiones
- **Opción 3 y opción 2.** `packages/promotions` recibe sin cambiar su contenido (`git mv`) la validación, el evaluador, el repartidor de descuentos y su prueba de contrato. `sale-promotions.ts` (IVA, nombres y revisiones, solo de la caja) se queda en `apps/pos` y `apps/pos/src/shared/promotions/index.ts` reexporta todo, así la caja importa igual. `packages/money` usa imports sin extensión con `moduleResolution: Bundler`, igual que el paquete nuevo; todo lo que los consume (Vite, Vitest y Next.js con `transpilePackages`) los entiende. La imagen del panel copia ambos paquetes.
- **Estados** con el día de negocio de la Ciudad de México: *vencida* si su último día ya pasó (gana sobre *pausada*, para no ofrecer reanudar algo terminado), *pausada* si `active` es falso, *programada* si empieza después de hoy y si no, *activa*. La lista se ordena así, luego por prioridad (la que gana en caja) y por nombre, con filtros por estado en la URL.
- **Formulario por partes** («¿Qué hace?», «¿A qué aplica?», «¿Cuándo?»). Las acciones son un registro (`ACTION_KINDS`): cada una trae sus campos, cómo leerlos y cómo describirse. La versión 2 (3x2, combos, volumen) agrega entradas sin tocar el resto. Pesos y porcentajes se leen como texto y se pasan a enteros moviendo el punto (`12.345` → `123450`, `12.5 %` → `1250` pb), nunca con `float`. La definición se valida en el navegador y otra vez en el servidor con el mismo `parsePromotionRule`, y cada código se traduce a una frase en español junto a su campo.
- **Vista previa:** evalúa la regla como activa en el primer día en que aplica (hoy o su inicio), con la cantidad mínima o una unidad, y junto con las demás reglas del negocio: si otra gana en caja, lo dice. Categorías y marcas se previsualizan como si el producto de ejemplo fuera de la primera, porque el catálogo aún no tiene esos campos.
- **Aviso fijo** de que una caja anterior a la 0.2.43 deja de sincronizar al recibir la primera regla: el panel no conoce las versiones de las cajas.
- El formulario crea y edita reglas de la versión 1. Una regla de la versión 2 que use acumulación, toda la venta o una acción de grupo (3x2, combo, volumen, descuento sobre la venta) se lista con su descripción y solo se puede archivar; una que el panel no puede leer se lista con su nombre y fechas.

## Consecuencias
- No cambia el núcleo. Editar usa la lista (no hay `GET` de una regla); un producto quitado del catálogo sale de la regla al guardarla, y la pantalla lo avisa.
- Un cambio al evaluador se hace en `packages/promotions` y llega a la caja y al panel a la vez.
- Editar las acciones de la versión 2 es agregarlas al registro `ACTION_KINDS`, con sus campos.
