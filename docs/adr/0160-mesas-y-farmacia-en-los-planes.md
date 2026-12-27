# ADR 0160: Mesas y farmacia en los planes

Estado: Aceptada · Fecha: 2026-12-27 · Corrige F4-03 (ADR 0156) para los módulos de F4-19 y F4-21 (ADR 0158).

## Contexto
Los planes (ADR 0156) dicen qué módulos enciende cada uno con `PlanModule`, pero los módulos «Restaurante» (`dining`) y «Farmacia» (`pharmacy`) del ADR 0158 llegaron después y no estaban en la lista: cualquier negocio, también uno del plan Gratis, podía encenderlos en «Módulos». Algunos negocios ya pudieron haberlos encendido.

## Opciones de plan
1. **Solo Pro.** Una fonda pequeña o una farmacia de barrio pagaría el plan de varias sucursales para usar mesas o el reporte de recetas. Demasiado caro para lo que son.
2. **Desde Básico** (también Pro e Interno). Gratis queda como prueba de la venta, el inventario y las compras; el primer plan de pago trae lo que un giro necesita para operar.
3. **También en Gratis.** El plan Gratis dejaría de distinguirse para restaurantes y farmacias.

## Opciones para los negocios que ya los tienen encendidos
1. **Apagarlos con una migración.** Una caja en servicio dejaría de mostrar las mesas abiertas a media jornada. Rechazada.
2. **Respetarlos (grandfather).** Lo encendido sigue encendido; solo se revisa el plan al encender.

## Decisión
- **Plan: opción 2.** `DINING` y `PHARMACY` entran a `PlanModule`; Básico los incluye y Pro e Interno los tienen porque incluyen todos. Gratis no.
- **Regla de receta.** Pedir y retener la receta de un producto sigue funcionando en todos los planes, encendido o no el módulo: el plan solo decide el reporte «Ventas con receta» y el aviso del panel, nunca deja de pedir una receta.
- **Dónde se aplica.** `BusinessModules.set` pregunta a `PlanLimits.requireModule` solo al pasar un módulo de apagado a encendido; si el plan no lo incluye responde `402 plan_module_unavailable` y no cambia nada. Apagar siempre se puede.
- **Negocios con el módulo encendido: opción 2.** Sin migración. El módulo sigue encendido, la caja lo sigue recibiendo en `GET /sync/business-setup` y el dueño lo puede apagar; una vez apagado, el plan decide si se vuelve a encender.
- **Panel.** `GET /business/modules/available` (permiso `report.view`, igual que `GET /business/modules`) dice el plan y qué módulos incluye. «Módulos» muestra un módulo no incluido como «No está incluido en tu plan …» sin botón, y uno encendido que el plan ya no incluye con el aviso de que, apagado, no vuelve. Si el panel no puede leer el plan deja la fila como antes: el núcleo rechaza de todos modos. El plan también los muestra con nombre en la comparación.
- Sin migración ni contrato: el endpoint nuevo es aditivo y un panel viejo lo ignora.

## Consecuencias
- Los módulos de los planes vuelven a ser la única lista; un módulo nuevo debe entrar a `PlanModule` el día que nace.
- Un negocio que se pase a Gratis (F4-04) conserva lo encendido hasta apagarlo.
- Pruebas: JUnit con Testcontainers (`DiningAndPrescriptionsSyncTest`: Gratis no enciende, Básico sí, uno encendido sigue y se apaga, apagado ya no vuelve) y Vitest de la fila del panel.
