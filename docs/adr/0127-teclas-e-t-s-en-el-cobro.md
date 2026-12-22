# ADR 0127: Teclas E, T y S para elegir cómo se paga

Estado: Aceptada · Fecha: 2026-12-21 · Concreta E1-84. Reemplaza los atajos F5, F6 y F7 del cobro del ADR 0026 y del ADR 0028.

## Contexto
El dueño pidió elegir la forma de pago con una letra: `E` efectivo, `T` tarjeta y `S` transferencia (SPEI), con el efectivo ya elegido al abrir el cobro. Hasta hoy el cobro abría con el foco en «Efectivo recibido» vacío, y F5, F6 y F7 llenaban lo que faltaba en efectivo, transferencia o tarjeta. Una letra no puede funcionar dentro de una caja de texto: la referencia de una transferencia y el folio de la terminal llevan letras (`SPEI-…`, `A48291`).

## Opciones
**Dónde está el foco al abrir el cobro**
1. **En «Efectivo recibido», como antes.** Las letras nunca llegarían al formulario, porque la caja tiene el foco.
2. **En un grupo «Forma de pago» con Efectivo elegido.** Las letras funcionan desde que abre, y un dígito tecleado ahí empieza el efectivo recibido.

**Qué hace una letra**
1. **Pone todo el total en ese método y borra los otros.** Rompe el pago mixto: 16 en efectivo y el resto con tarjeta.
2. **Pone en ese método lo que dejan los importes tecleados a mano.** Lo automático se mueve; lo tecleado se queda.

**Qué pasa con F5, F6 y F7**
1. **Se quedan junto a las letras.** Dos maneras de hacer lo mismo, y F5 a F7 ya son atajos de la pantalla de venta.
2. **Se quitan.** Las letras los reemplazan. F8 (todo a crédito) se queda, porque el crédito no tiene letra.

## Decisión
- Opción 2 en las tres preguntas.
- **Al abrir**, el grupo «Forma de pago» (`radiogroup`) tiene Efectivo elegido y el foco, y el efectivo muestra el total: F2 cobra una venta exacta en efectivo con una sola tecla. Teclear `1`, `5`, `0` desde ahí escribe 150 en «Efectivo recibido» y muestra el cambio, como antes.
- **Las letras** `E`, `T` y `S`, en mayúscula o minúscula, eligen el método solo cuando el foco no está en una caja de texto, de número, una lista o un área de texto (`isTypingTarget`). Con Ctrl, Alt o la tecla de Windows no hacen nada. `paymentKeyAction` (`renderer/checkout/payment-keys.ts`) es la única regla, y no depende del navegador.
- **El método elegido es automático**: muestra el total menos lo tecleado a mano en los otros métodos, el crédito y los puntos, hasta que el cajero escribe su importe. Así, 16 en efectivo y luego `T` dejan $100 en tarjeta, como hacía F7.
- **El foco después de la letra:** `T` va al folio de la terminal y `S` a la referencia, porque sin ellos no se puede cobrar; `E` se queda en el grupo. Enter en la última caja regresa el foco al grupo, donde las letras vuelven a funcionar. Un clic en el botón del método hace lo mismo que su letra.
- **Pantalla:** cada botón muestra su letra (`<kbd>E</kbd>`), y se quitaron las pistas «F5 Efectivo exacto», «F6 Todo por transferencia» y «F7 Todo con tarjeta». La guía de teclas del README de la caja se actualizó.

## Consecuencias
- Cobrar en efectivo exacto pasa de dos teclas (F5, F2) a una (F2). Cobrar con tarjeta es `T`, el folio y F2.
- El mismo formulario sirve a «¿Con qué se pagó?» de la recuperación y a la captura atrasada, así que ahí también cambian las teclas.
- Las pruebas que esperaban el foco en «Efectivo recibido» al abrir ahora esperan el foco en «Efectivo».
- El lector de códigos que dispare dígitos en el cobro los escribe en el efectivo recibido, igual que antes; su Enter no cobra (ADR 0026).

## Alternativas descartadas
- **Atajos con Alt (`Alt+E`):** funcionan dentro de las cajas, pero son dos teclas y el dueño pidió la letra sola.
- **Ignorar las letras solo en las cajas de texto libre y dejarlas en las de importes:** las cajas de importe no aceptan letras, pero la regla «nunca dentro de una caja» es más fácil de explicar y de probar.
