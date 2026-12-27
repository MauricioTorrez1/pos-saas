package io.github.mauriciotorrez1.pos.core.integrations.web;

import io.github.mauriciotorrez1.pos.core.integrations.IntegrationNotFoundException;
import io.github.mauriciotorrez1.pos.core.integrations.InvalidIntegrationRequestException;
import io.github.mauriciotorrez1.pos.core.integrations.PublicApiQueries;
import io.github.mauriciotorrez1.pos.core.integrations.PublicApiQueries.ApiProduct;
import io.github.mauriciotorrez1.pos.core.integrations.PublicApiQueries.ApiSale;
import io.github.mauriciotorrez1.pos.core.integrations.PublicApiQueries.ApiStock;
import io.github.mauriciotorrez1.pos.core.integrations.PublicApiQueries.Page;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * The public API, version 1 (F4-10, ADR 0157): read only, for the programs of a business with an API key and the scope
 * of each endpoint. A new version gets a new path; version 1 only ever gains optional fields. The contract is
 * {@code /api/v1/openapi.yaml}.
 */
@RestController
@RequestMapping("/api/v1")
class PublicApiController {

    private static final String DEFAULT_LIMIT = "50";
    private static final String CONTRACT = "public-api/openapi-v1.yaml";

    private final PublicApiQueries queries;

    PublicApiController(PublicApiQueries queries) {
        this.queries = queries;
    }

    /**
     * Lists the products ({@code catalog:read}).
     *
     * @param after the {@code nextCursor} of the previous page
     * @param limit how many, from 1 to 200
     * @return a page of products with their price and codes
     */
    @GetMapping("/products")
    Page<ApiProduct> products(@RequestParam(required = false) UUID after, @RequestParam(defaultValue = DEFAULT_LIMIT) int limit) {
        return queries.products(after, limit);
    }

    /**
     * Reads one product ({@code catalog:read}).
     *
     * @param id the product
     * @return the product
     */
    @GetMapping("/products/{id}")
    ApiProduct product(@PathVariable UUID id) {
        return queries.product(id).orElseThrow(() -> new IntegrationNotFoundException("product", id));
    }

    /**
     * The stock of the products ({@code stock:read}).
     *
     * @param productId one product, optional
     * @return the stock of each product
     */
    @GetMapping("/stock")
    List<ApiStock> stock(@RequestParam(required = false) UUID productId) {
        return queries.stock(productId);
    }

    /**
     * Lists the completed sales ({@code sales:read}).
     *
     * @param from  the first moment, ISO-8601 such as {@code 2026-12-01T06:00:00Z}, included
     * @param to    the last moment, excluded
     * @param after the {@code nextCursor} of the previous page
     * @param limit how many, from 1 to 200
     * @return a page of sales without their lines
     */
    @GetMapping("/sales")
    Page<ApiSale> sales(@RequestParam(required = false) String from, @RequestParam(required = false) String to,
                        @RequestParam(required = false) UUID after, @RequestParam(defaultValue = DEFAULT_LIMIT) int limit) {
        return queries.sales(instant(from, "from"), instant(to, "to"), after, limit);
    }

    /**
     * Reads one sale with its lines and payments ({@code sales:read}).
     *
     * @param id the sale
     * @return the sale
     */
    @GetMapping("/sales/{id}")
    ApiSale sale(@PathVariable UUID id) {
        return queries.sale(id).orElseThrow(() -> new IntegrationNotFoundException("sale", id));
    }

    /**
     * The OpenAPI contract of version 1. It is open: it describes the API, it holds no data.
     *
     * @return the YAML document
     * @throws IOException if the document is missing from the build
     */
    @GetMapping(path = "/openapi.yaml", produces = "application/yaml")
    ResponseEntity<String> contract() throws IOException {
        try (InputStream document = getClass().getClassLoader().getResourceAsStream(CONTRACT)) {
            if (document == null) {
                throw new IOException(CONTRACT + " is missing");
            }
            return ResponseEntity.ok().cacheControl(CacheControl.noCache())
                    .contentType(MediaType.parseMediaType("application/yaml"))
                    .body(new String(document.readAllBytes(), StandardCharsets.UTF_8));
        }
    }

    private static Instant instant(String text, String name) {
        if (text == null || text.isBlank()) {
            return null;
        }
        try {
            return Instant.parse(text);
        } catch (DateTimeParseException notAnInstant) {
            throw new InvalidIntegrationRequestException(name + " must be an ISO-8601 instant such as 2026-12-01T06:00:00Z");
        }
    }
}
