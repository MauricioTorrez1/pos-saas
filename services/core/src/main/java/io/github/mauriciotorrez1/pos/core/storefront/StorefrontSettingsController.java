package io.github.mauriciotorrez1.pos.core.storefront;

import io.github.mauriciotorrez1.pos.core.identity.AppUser;
import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.CatalogProductNotFoundException;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.InvalidStorefrontException;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.SlugTakenException;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * {@code /storefront}: the owner's side of the storefront (ADR 0155). Only the owner ({@code storefront.manage}) turns
 * it on, names it and picks what is public, because doing so publishes the business on the internet.
 */
@RestController
class StorefrontSettingsController {

    private final StorefrontSettings settings;
    private final UserDirectory directory;

    StorefrontSettingsController(StorefrontSettings settings, UserDirectory directory) {
        this.settings = settings;
        this.directory = directory;
    }

    /**
     * Reads the settings of the storefront.
     *
     * @return the settings, or the defaults of a business that never set them
     */
    @GetMapping("/storefront/settings")
    StorefrontSettings.Settings read() {
        return settings.read();
    }

    /**
     * Changes the settings of the storefront. Sending the values in force changes nothing.
     *
     * @param request the new settings
     * @param jwt the token of the caller
     * @return the settings now in force
     */
    @PutMapping(path = "/storefront/settings", consumes = MediaType.APPLICATION_JSON_VALUE)
    StorefrontSettings.Settings change(@RequestBody StorefrontSettings.Settings request, @AuthenticationPrincipal Jwt jwt) {
        return settings.change(request, actor(jwt));
    }

    /**
     * Lists the products of the catalog with whether each is published.
     *
     * @param query a part of the name
     * @param published only the published ones
     * @return up to 100 products by name
     */
    @GetMapping("/storefront/products")
    List<StorefrontSettings.ListedProduct> products(@RequestParam(required = false) String query,
            @RequestParam(defaultValue = "false") boolean published) {
        return settings.products(query, published);
    }

    /**
     * Publishes a product, or changes its storefront fields.
     *
     * @param id the product
     * @param request its storefront fields
     * @param jwt the token of the caller
     * @return the fields now in force
     */
    @PutMapping(path = "/storefront/products/{id}", consumes = MediaType.APPLICATION_JSON_VALUE)
    StorefrontSettings.Publication publish(@PathVariable UUID id, @RequestBody StorefrontSettings.Publication request,
            @AuthenticationPrincipal Jwt jwt) {
        return settings.publish(id, request, actor(jwt));
    }

    /**
     * Takes a product off the storefront.
     *
     * @param id the product
     * @param jwt the token of the caller
     * @return no content
     */
    @DeleteMapping("/storefront/products/{id}")
    ResponseEntity<Void> unpublish(@PathVariable UUID id, @AuthenticationPrincipal Jwt jwt) {
        settings.unpublish(id, actor(jwt));
        return ResponseEntity.noContent().build();
    }

    private UUID actor(Jwt jwt) {
        AppUser actor = directory.findActiveBySubject(jwt.getSubject())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN));
        return actor.id();
    }

    @ExceptionHandler(InvalidStorefrontException.class)
    ProblemDetail invalid(InvalidStorefrontException invalid) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.UNPROCESSABLE_CONTENT,
                "The field " + invalid.field() + " is out of range. Nothing changed.");
        problem.setProperty("code", "invalid_setting");
        problem.setProperty("field", invalid.field());
        return problem;
    }

    @ExceptionHandler(SlugTakenException.class)
    ProblemDetail taken(SlugTakenException taken) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.CONFLICT,
                "Another business already uses that address. Choose another.");
        problem.setProperty("code", "slug_taken");
        return problem;
    }

    @ExceptionHandler(CatalogProductNotFoundException.class)
    ProblemDetail productNotFound(CatalogProductNotFoundException notFound) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.NOT_FOUND, "The catalog has no such product.");
        problem.setProperty("code", "product_not_found");
        return problem;
    }
}
