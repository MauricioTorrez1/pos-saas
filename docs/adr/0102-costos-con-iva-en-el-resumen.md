# ADR 0102: Los costos de «Resumen» se muestran con IVA

Estado: Aceptada · Fecha: 2026-12-10 · Concreta E1-73. Se apoya en los ADR 0011 (dinero en enteros), 0049 (costo promedio), 0060 (tablero), 0072 (estado de resultados), 0073 (reporte ilustrado), 0099 (ticket del corte) y 0100 (ventas canceladas).

## Contexto
El dueño lo pidió en la tienda: «El costo de los productos en el menú resumen (F11) debe de aparecer con IVA». En F11 las ventas ya se leen con IVA (ventas totales, venta neta, más vendidos), pero el costo de lo vendido, la utilidad, el costo unitario de «Más vendidos» y el valor del inventario salían sin IVA. Al dueño le cuesta comparar: él compra y pone precios con IVA, y el comparador de proveedores (ADR 0089) ya muestra los costos con IVA.

El costo que guarda la caja (`product.unit_cost_e6` y las entradas del libro de inventario) es **sin IVA**, como en compras: la cuenta por pagar al proveedor ya le suma el IVA de cada producto al recibir.

## Decisiones

### Cómo se calcula el costo con IVA
- Por producto, con **su tasa de IVA actual** (`product.tax_factor`, `product.tax_rate_bp`): exento o tasa 0 % cuesta lo mismo con o sin IVA; 16 % y la tasa de frontera de 8 % se suman tal cual.
- En enteros, con una sola redondeada a la mitad hacia arriba por producto y periodo: `round_half_up(cantidad_milésimas × costo_e6 × (10 000 + tasa_bp) / (10⁷ × 10 000))` (`costWithVatInCents`). El costo unitario con IVA de «Más vendidos» es `round_half_up(costo_e6 × (10 000 + tasa_bp) / 10 000)` en millonésimas. Nunca `float`.
- Se usa la tasa actual del producto, no la de cada renglón vendido: el costo también es el actual (ADR 0049), y un cambio de tasa es raro. Si pasa, el costo con IVA de un periodo viejo usa la tasa nueva; la cifra sin IVA no cambia.

### Lo que muestra F11
- **Rentabilidad:** «Costo de lo vendido (con IVA)» es la cifra grande y debajo dice «Sin IVA $…». «Utilidad bruta (con IVA)» = venta neta con IVA de los productos con costo − su costo con IVA, con la utilidad sin IVA debajo. «Inventario a costo (con IVA)» igual.
- **Margen:** compara **con IVA contra con IVA**: utilidad con IVA entre la venta neta con IVA de los productos con costo. Así lo que el dueño ve en pantalla se resta y se divide sin trucos (venta − costo = utilidad). Como a cada producto se le suma la misma tasa en la venta y en el costo, el porcentaje sale igual que sin IVA salvo centavos de redondeo; con tasas mezcladas pondera por lo cobrado. Nunca se compara un precio con IVA contra un costo sin IVA.
- **Más vendidos:** «Costo unitario (con IVA)» con «sin IVA» chico al lado, y «Utilidad (con IVA)» con la de sin IVA al lado. Ordenar «Por utilidad» usa la utilidad con IVA.
- **Inventario:** el valor total y cada renglón, con IVA y una columna «Sin IVA». «Sin movimiento» se ordena por valor con IVA.
- **La utilidad con IVA incluye el IVA de la diferencia**, que se le paga al SAT. La utilidad real del negocio es la del «Estado de resultados», que sigue sin IVA; por eso la línea sin IVA siempre queda a la vista.

### El estado de resultados sigue sin IVA
Es contabilidad: el IVA no es ingreso ni gasto, y si el costo fuera con IVA y las ventas sin IVA el estado dejaría de sumar. Por eso su renglón «Costo de lo vendido» se queda sin IVA y **al lado** dice «Con IVA: $…»; el detalle por producto gana la columna «Con IVA» y su total. Es la única pantalla donde el costo con IVA no es la cifra principal, y está explicado en pantalla.

### Exportaciones, reporte ilustrado y ticket del corte
- Excel y PDF del tablero: costo y utilidad con IVA y sin IVA en renglones propios, costo unitario y utilidad por producto con y sin IVA, y el inventario con las dos columnas.
- Excel y PDF del estado de resultados: la columna «Con IVA» del costo por producto y una nota con el costo total con IVA.
- Reporte ilustrado (ADR 0073): la tarjeta «Utilidad bruta (con IVA)», las gráficas de lo que dejó y de lo que costó cada producto con IVA, y el inventario con IVA y sin IVA. La cascada de ventas a utilidad sigue el estado de resultados (sin IVA).
- Ticket del corte (ADR 0099): «Costo vendido c/IVA» y «Utilidad bruta c/IVA» con su renglón «sin IVA» abajo, y el mismo margen de F11. La cajera sin permiso sigue sin ver nada de eso.

### Quién lo ve
Igual que antes: solo el dueño o una cajera con su PIN. A la cajera en su turno no se le manda ninguna cifra de costo, con o sin IVA (hay prueba).

## Consecuencias
- Sin migración ni cambios de contrato con el núcleo: se calcula al leer. `PeriodTotals` gana `costOfGoodsWithVatCents` y `grossProfitWithVatCents`; `TopSeller`, `costWithVatE6` y `profitWithVatCents`; `StockLine` e `InventorySection`, `valueWithVatCents`; `IncomeStatement`, `costOfGoodsWithVatCents`, y cada renglón del costo por producto, `costWithVatCents`; `CutProfit`, las dos cifras con IVA.
- `marginBp` cambia de definición (ahora con IVA en los dos lados); sus valores casi no se mueven.
- Caja 0.2.29 (o la siguiente libre al fusionar).

## Alternativas descartadas
- **Cambiar el costo guardado a «con IVA»:** rompería el costo promedio, compras, el núcleo y la factura; el costo sin IVA es el que pide la contabilidad.
- **Costo con IVA y utilidad sin IVA en la misma tarjeta:** venta con IVA − costo con IVA no daría la utilidad mostrada y el dueño vería cifras que no cuadran.
- **Todo el estado de resultados con IVA:** contaría el IVA como ingreso, contra lo que dice el ADR 0072.
- **Usar la tasa de cada renglón vendido:** daría tasas distintas para el mismo producto en un periodo y no aplica al inventario, que no tiene renglón de venta.
