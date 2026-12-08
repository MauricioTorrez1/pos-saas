# ADR 0098: Avisos compactos y menú principal agrupado en la caja

Estado: Aceptada · Fecha: 2026-12-08 · Concreta E1-67 (RNF-13). Se apoya en los ADR 0070 (fondo de caja y «Solo administrar»), 0080 (captura de un día atrasado) y en el rediseño con tokens de E1-48.

## Contexto
El dueño reportó con fotos de la tienda dos molestias de la caja 0.2.24:
1. Los avisos («Capturando ventas del martes 24…», «Solo administrar: la caja no está abierta…», «Hay mucho efectivo en el cajón…») ocupaban **media pantalla** y empujaban la venta hacia abajo.
2. La barra superior se partía en dos renglones: nombre, persona, «Caja abierta», «Abrió Mauricio · 08/12/26, 10:15 a.m.» en cinco líneas y trece botones sin orden, tres de ellos sin tecla.

La causa del primero no era el texto: `.register` es una cuadrícula de tres filas (`auto 1fr auto`: encabezado, venta, pie) y cada aviso entraba como un hijo más. El primer aviso tomaba la fila elástica `1fr` y la venta quedaba en una fila `auto`.

## Decisiones

### Una franja de avisos con su propia fila
- La cuadrícula pasa a cuatro filas: encabezado, **avisos**, venta (`minmax(0, 1fr)`) y pie. Todos los avisos viven en un solo contenedor `.register-notices`, que vacío mide cero. Así ningún aviso puede volver a quedarse con el espacio de la venta.
- Un solo componente, `CompactNotice`, para todos: una línea delgada (unos 36 px) con ícono, frase corta, «ver más» para el resto de la explicación, un botón opcional con su tecla y una «×» para cerrar.
- Tres tonos. **Crítico** (captura atrasada, caja sin abrir): franja de color con borde, muestra todo el texto de una vez y **no se puede cerrar**, porque son estados que la cajera nunca debe perder de vista. **Advertencia** (retiro parcial sugerido, corte antes de cerrar): detalles detrás de «ver más» y se puede cerrar; el retiro vuelve a salir la siguiente vez que el cajón se llene. **Info**: igual, sin color de alerta.
- Los mensajes pasajeros de la venta (producto no encontrado, error al cobrar) siguen dentro de la venta: son respuesta a lo que se acaba de hacer, no estados.

### Menú principal agrupado en una fila
- Izquierda: negocio, persona, ficha «Caja abierta/cerrada» y el turno en letra chica de un renglón («Abrió Mauricio · 10:15 a.m.»; con día si es de otro día). La fecha completa queda en el `title`.
- Derecha: seis lugares en este orden: **Venta** (Ventas, Devolución, Cotizaciones, Apartados), **Clientes** (Clientes, Por cobrar), **Inventario** (Faltantes, Pedido a proveedor), **Caja**, **Dueño** (Administración, Resumen, Ajustes, Apariencia) y **Salir**.
- Un grupo con una sola opción disponible se muestra como botón directo (por ejemplo, la cajera ve «Devolución F4» en lugar de un menú de uno). Un grupo vacío no aparece.
- Cada opción muestra su tecla. Teclas nuevas libres para las que no tenían: **Clientes `Mayús F5`**, **Apartados `Mayús F6`**, **Por cobrar `Mayús F7`** (solo dueño). Se evitó `Mayús F10`, que Windows usa para el menú contextual. Las teclas se pueden cambiar en «Ajustes» como las demás; un mapa guardado por una caja anterior toma estas por omisión (si chocaran, vuelve completo a las de fábrica, como ya hacía `ToolsStore`).
- Teclado: Enter, Espacio o ↓ abren; ↑ abre en la última; ↑ ↓ Inicio Fin se mueven; ← → saltan al menú vecino; Esc, Tab o un clic fuera cierran y la escritura vuelve a la caja de búsqueda. Mientras un menú está abierto, las teclas de la venta no corren, y la caja de búsqueda no le roba el foco (su `blur` ya respetaba los `dialog` abiertos; ahora también `[role='menu']`).
- Los botones siguen fuera del orden de Tab (`tabIndex=-1`): el lector de código manda texto a la caja de búsqueda y Tab no debe sacarlo de ahí.

## Alternativas descartadas
- **Avisos como tarjetas flotantes en una esquina**: tapan parte del carrito o del total y se confunden con los diálogos.
- **Solo achicar la letra de los avisos**: no arreglaba la causa (la fila `1fr`), y con dos avisos el problema volvía.
- **Barra con desbordamiento («Más…») automático**: cambia de lugar las opciones según el ancho y la cajera ya no las encuentra con la vista; con grupos fijos caben en una fila desde 1366 px.
- **Barra lateral**: le quita ancho a la venta, que es lo que el dueño quiere cuidar.

## Consecuencias
- A 1366×768 y 1920×1080 la barra queda en un renglón (menos de 64 px) y un aviso mide menos de 52 px; la venta conserva más del 60 % de la altura. Lo comprueba `e2e/top-bar.spec.ts`, que también guarda las capturas.
- Las pruebas que daban clic en «Clientes» o «Apartados» usan `chooseFromMenu` del arnés de Playwright.
- Respeta tema claro u oscuro y el color de acento del dueño: todo sale de los tokens (`--warn`, `--accent-soft`, `--surface`, `--sign`).
