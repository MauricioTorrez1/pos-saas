# ADR 0120: Explicaciones de las sugerencias con Claude, sin cifras inventadas

Estado: Aceptada · Fecha: 2026-12-21 · Concreta F5-07. Se apoya en los ADR 0069 y 0079 (Claude ya se usa en el servicio de analítica), 0114 (pronóstico) y 0116 (ABC y lentos, cuyas filas traen su razón y sus cifras).

## Contexto
Los análisis del servicio de analítica ya dicen **qué** producto merece atención: los lentos (F5-03) con su razón (`never_sold` o `no_sale_in_window`) y sus cifras, el ABC (F5-11) con su clase y su aporte, y el pronóstico (F5-10) con la demanda esperada y su rango. El dueño no lee tablas: necesita dos o tres frases en español que digan **por qué** y qué hacer, y para las promociones un texto corto de publicación (la especificación pide que «la IA explica la sugerencia y redacta la publicación»).

Hay tres restricciones:
- **Un modelo de lenguaje inventa números** si se le deja. Una cifra equivocada frente al dueño destruye la confianza en todo el sistema.
- **Producción debe costar casi $0** y el servicio tiene que funcionar sin llave de API.
- **Privacidad**: el modelo no debe recibir datos de clientes, el nombre del negocio ni nada de otro negocio.

## Decisiones

### Qué se manda y qué regresa
- Cada sugerencia es una `Suggestion`: tipo (`slow_mover`, `abc`, `forecast`), código de razón, **nombre del producto** y un diccionario `facts` con las cifras **ya escritas en español** («$4,350.00», «2.5 kg», «3 de octubre de 2026», «12.35 %»). Se arman en `explanations/builders.py` solo con lo que trae la fila del análisis; ahí no se calcula ninguna cifra nueva.
- Al modelo viaja únicamente `kind`, `reason_code`, `product_name`, `facts` y `wants_post`. **El `tenant_id` nunca viaja**; solo sirve para el límite diario y la carpeta de la caché. Una prueba lo verifica.
- El nombre del producto se lee aparte (`explanations/names.py`) de la misma copia de solo lectura de `pos.db`, filtrado por negocio. Se limpia a una línea de 120 caracteres. El system prompt dice que es dato y no instrucción.
- La respuesta usa **structured outputs** (`output_config.format` con un JSON Schema de `explanation` y `post`), así que siempre es JSON válido cuando el modelo termina (`end_turn`).
- Solo los lentos piden publicación, porque son los candidatos a promoción. La publicación **no lleva precio ni descuento**: el precio de una promoción lo decide el núcleo con el filtro de margen (F5-06) y lo aprueba el dueño (F5-08).

### Ninguna cifra inventada
- `explanations/figures.py` extrae cada cifra del texto y de la publicación (dígitos con separadores, a la mexicana: coma de miles y punto decimal) y la compara como `Decimal` contra las cifras de `facts` y del nombre del producto (que suele traer medidas: «Broca 1/4»). `$4,350.00`, `4350` y `4,350.0` son la misma cifra; `$4,351.00` no.
- También se rechazan los números escritos con palabras («noventa», «diez», «docena»), porque no se pueden comparar.
- **Si una sola cifra no coincide, se descarta la respuesta entera y se usa la plantilla.** No se intenta corregir el texto ni se vuelve a preguntar (eso costaría el doble).

### Plantillas deterministas
- `explanations/templates.py` tiene una plantilla en español por cada código de razón: `never_sold`, `no_sale_in_window`, `abc_a`, `abc_b`, `abc_c`, `abc_missing_cost`, `forecast_range`, `forecast_point` y `forecast_no_demand`. Solo unen los `facts`, así que siempre pasan la verificación de cifras.
- La plantilla se usa cuando no hay llave (`no_api_key`), se agotó el límite (`daily_limit`), falla la API (`api_error`, `api_busy`, `api_unreachable`, `api_not_authorized`), el modelo se niega (`model_refused`), se corta (`answer_cut`), responde algo que no se puede leer (`malformed_answer`) o mete una cifra que no está (`invalid_figures`). El motivo queda en `fallback_reason`.

### Modelo
- **`claude-haiku-5-5` por omisión**, configurable con `EXPLANATIONS_MODEL`. Es el modelo vigente más barato (documentación oficial del 2026-12-21: $0.10 / $0.50 por millón de tokens de entrada y de salida con prompts de hasta 100,000 tokens), soporta structured outputs y la tarea es redacción corta, no razonamiento. La matriz de catálogos sigue con Opus 5.5 (ADR 0079) porque ahí sí hay que razonar equivalencias.
- `effort: "low"`: Haiku 5.5 trae `medium` por omisión y aquí basta con poco razonamiento. `max_tokens` es 2,048, para que una respuesta cortada no se confunda con una buena.
- Haiku 5.5 no tiene respaldo (*fallback*) del lado del servidor para negativas; una negativa simplemente usa la plantilla.

### Prompt caching
- Las instrucciones son un system prompt **fijo** de unos 1,000 tokens con `cache_control: {"type": "ephemeral"}` (5 minutos), por encima del mínimo de 512 tokens de Haiku 5.5. Lo único que cambia entre peticiones es el mensaje del usuario con los hechos, que va después del punto de caché. En una corrida de 20 sugerencias, la primera escribe la caché y las demás la leen al 10 % del precio de entrada.

### Caché de explicaciones por hash de los hechos
- La llave es el SHA-256 del JSON canónico de la versión del prompt, el modelo, el tipo, la razón, el nombre y los `facts`. El negocio no entra en la llave, solo decide la carpeta (`answers/<sha256 del negocio>/<llave>.json`, para que ningún id se vuelva ruta).
- Se guarda **solo lo que escribió el modelo y pasó la verificación**. Las plantillas no se guardan: así, en cuanto se configura la llave o se renueva el límite, se intenta el modelo.
- Volver a correr el análisis con las mismas cifras no paga nada. Si cambia una cifra (por ejemplo, la existencia), cambia la llave y se pide una nueva. Al leer de la caché se vuelve a verificar el texto.
- La carpeta es `EXPLANATIONS_CACHE_DIR` (por omisión `~/.cache/pos-analytics/explanations`) y sirve igual para los endpoints y para la línea de comandos.

### Límites por negocio y por día
- `EXPLANATIONS_MAX_REQUESTS_PER_DAY` (100 por omisión) y `EXPLANATIONS_MAX_TOKENS_PER_DAY` (150,000 por omisión, sumando entrada, salida y caché). Un 0 apaga el modelo.
- La petición se **reserva antes de enviarla** y sus tokens se suman al llegar la respuesta, aunque luego se descarte por cifras. El día es el día local de la tienda (UTC−6).
- Los contadores se guardan en `usage/` dentro de la misma carpeta, así que también se respetan entre corridas de la línea de comandos. Hoy el servicio corre en una sola instancia; con varias habrá que moverlos a Redis.

### Llave de API
- **Solo de `ANTHROPIC_API_KEY`**, y se pasa explícita al cliente. Sin ella no se crea ningún cliente y no sale ninguna petición: todo se explica con plantillas y el servicio cuesta $0. No se toman otras credenciales del entorno (como un perfil de `ant auth login`) para que nunca se cobre por accidente.

### Interfaz
- `explain(suggestion) -> Explanation` con `text`, `post`, `source` (`model` o `template`), `model`, `fallback_reason`, `cached` y los `facts` usados. `Explainer.explain_many` explica varias a la vez (cuatro en paralelo) conservando el orden.
- Línea de comandos: `pos-analytics abc ... --explain` y `pos-analytics slow-movers ... --explain`, con `--explain-limit` (20 por omisión, 50 como máximo).
- Endpoints: `GET /slow-movers`, `GET /abc-classification` y `GET /demand-forecast` aceptan `explain=true` y `explain_limit` (1 a 50). Solo se explican las primeras filas, que son las más importantes del orden del análisis. Sin `explain` la respuesta no cambia.

### Costo estimado
Con unas 50 sugerencias por semana (unas 218 al mes) y precios de Haiku 5.5 del 2026-12-21:

| Concepto por petición | Tokens | Precio por millón | Costo |
| --- | --- | --- | --- |
| Instrucciones leídas de la caché | ~1,100 | $0.01 | $0.000011 |
| Hechos (entrada sin caché) | ~200 | $0.10 | $0.000020 |
| Respuesta (texto, publicación y razonamiento breve) | ~300 | $0.50 | $0.000150 |
| **Total por petición** | | | **~$0.00018** |

- 218 peticiones × $0.00018 ≈ **$0.04 USD al mes**. Más unas 20 escrituras de caché al mes (1,100 tokens × $0.125 por millón ≈ $0.00014 cada una), unos $0.003.
- Con la caché de explicaciones, volver a correr sin cambios cuesta $0.
- Peor caso sin prompt caching y con 1,000 tokens de salida: ~$0.00063 por petición, **~$0.14 al mes**.
- **Techo duro** por los límites: 150,000 tokens al día, aunque todos fueran de salida, son $0.075 al día, **~$2.25 al mes por negocio**.

## Consecuencias
- El dueño lee explicaciones en español en cuanto pide `explain=true`, con o sin llave. Sin llave son las plantillas, que dicen lo mismo con menos naturalidad.
- Ninguna cifra que vea el dueño en una explicación puede venir del modelo: o la copió de los hechos o la respuesta se descartó.
- Habilitarlo es poner `ANTHROPIC_API_KEY` en el entorno del servicio de analítica. El modelo y los límites se cambian sin tocar código.
- F5-08 podrá guardar la explicación junto a la sugerencia aprobada, y F5-15 podrá evaluar la calidad con un conjunto fijo usando `source` y `fallback_reason`.

## Más adelante, no ahora
- Mostrar las explicaciones en el panel del dueño y en la bandeja de aprobación (F5-08).
- Explicar las sugerencias de combos (F5-04) y temporadas (F5-05) cuando existan, con sus propios códigos de razón.
- Usar la Message Batches API (50 % menos) para una corrida nocturna de todos los negocios cuando sean muchos.
- Mover la caché y los contadores a Redis cuando el servicio tenga más de una instancia.

## Alternativas descartadas
- **Dejar que el modelo escriba libre y confiar en el prompt**: un prompt reduce las cifras inventadas, pero no las elimina. Solo la verificación contra los hechos lo garantiza.
- **Pedirle al modelo plantillas con huecos (`{tied_up}`) y rellenarlas en código**: garantiza las cifras, pero el texto sale rígido y el modelo a veces deja huecos sin usar o inventa otros. Comparar las cifras del texto final es más simple y deja escribir natural.
- **Reintentar cuando una cifra no coincide**: duplica el costo y casi siempre repite el error. La plantilla ya es una respuesta correcta.
- **Sonnet 5.5 u Opus 5.5 por omisión**: 20 a 40 veces más caros por token para frases cortas que Haiku escribe bien. Quedan disponibles con `EXPLANATIONS_MODEL`.
- **Mandar el nombre del negocio o datos del cliente para personalizar el texto**: no aporta a la decisión del dueño y rompe la regla de privacidad.
