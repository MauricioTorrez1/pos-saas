# ADR 0131: Spring Boot 4.2 y Spring Modulith 2.2

Estado: Aceptada · Fecha: 2026-12-24 · Modifica el ADR 0008, la especificación y `CLAUDE.md`.

## Contexto
El ADR 0008 eligió Spring Boot 4.1 y pidió un ADR nuevo para cambiar de línea, aunque CI estuviera en verde. Dependabot propuso el grupo de Maven del PR 137: Boot 4.1.2 → 4.2.1, Modulith 2.1.2 → 2.2.0, Sentry 8.69.0, BouncyCastle 1.87 (corrige CVE-2026-103606), json-schema-validator 3.0.9 y el wrapper con Maven 3.10.3. El PR se fusionó en la limpieza de Dependabot del 2026-12-24, así que este ADR registra la decisión después del hecho.

## Opciones
1. **Seguir en 4.1.** Soporte OSS hasta julio de 2027; habría que subir de todos modos antes de esa fecha.
2. **Subir a 4.2 con Modulith 2.2.** Soporte OSS hasta diciembre de 2027 y comercial hasta diciembre de 2028.

## Decisión
Spring Boot 4.2.x con Spring Modulith 2.2.x. [`spring-modulith-core` 2.2.0 está compilado contra Spring Boot 4.2.0](https://repo1.maven.org/maven2/org/springframework/modulith/spring-modulith-core/2.2.0/spring-modulith-core-2.2.0.pom), así que la pareja se mantiene como pide el ADR 0008.

Revisión de cambios incompatibles en las notas de versión:
- Boot 4.2 deja de activar la reflexión de gRPC por omisión. El núcleo no usa gRPC.
- json-schema-validator 3.0.9 rechaza `date-time` sin `T` o sin zona cuando Ethlo está presente. Ningún contrato del repositorio usa el formato `date-time`.
- BouncyCastle 1.87 quita MD5 de los algoritmos permitidos para sellos de tiempo. El núcleo no valida sellos de tiempo.

Las pruebas de `Java` (JUnit 6, Testcontainers, aislamiento por RLS y contratos) pasaron con la versión nueva antes de fusionar.

## Consecuencias
- La fecha límite para la siguiente subida pasa del 31 de julio de 2027 al 31 de diciembre de 2027.
- Dependabot propondrá la línea 4.3 con Modulith 2.3; cambiar de línea vuelve a pedir un ADR nuevo.
- La próxima vez se escribe el ADR antes de fusionar, no después.
