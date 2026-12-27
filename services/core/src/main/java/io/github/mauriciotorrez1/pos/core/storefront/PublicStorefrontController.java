package io.github.mauriciotorrez1.pos.core.storefront;

import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.PublishedProductNotFoundException;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.StorefrontNotFoundException;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.TooManyRequestsException;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

/**
 * The public endpoints of the storefront (F3-01, F3-02, ADR 0155). They take no session and only read. Answers may be
 * cached for a minute by whoever sits in between; errors are never cached.
 */
@RestController
class PublicStorefrontController {

    private static final CacheControl PUBLIC_MINUTE = CacheControl.maxAge(Duration.ofMinutes(1)).cachePublic();

    private final PublicStorefront storefront;

    PublicStorefrontController(PublicStorefront storefront) {
        this.storefront = storefront;
    }

    /**
     * Lists the storefronts that are turned on, for the sitemap of the site.
     *
     * @return their slugs and when each last changed
     */
    @GetMapping("/public/storefronts")
    ResponseEntity<List<PublicViews.DirectoryEntry>> directory() {
        return ResponseEntity.ok().cacheControl(PUBLIC_MINUTE).body(storefront.directory());
    }

    /**
     * Shows the front page of a storefront.
     *
     * @param slug the name of the storefront in its address
     * @return its name, description and categories
     */
    @GetMapping("/public/storefronts/{slug}")
    ResponseEntity<PublicViews.Storefront> storefront(@PathVariable String slug) {
        return ResponseEntity.ok().cacheControl(PUBLIC_MINUTE).body(storefront.storefront(slug));
    }

    /**
     * Lists a page of the products of a storefront.
     *
     * @param slug the name of the storefront in its address
     * @param query a part of the name
     * @param category only this category
     * @param page the page, from 1
     * @return the products of the page
     */
    @GetMapping("/public/storefronts/{slug}/products")
    ResponseEntity<PublicViews.ProductPage> products(@PathVariable String slug,
            @RequestParam(required = false) String query, @RequestParam(required = false) String category,
            @RequestParam(defaultValue = "1") int page) {
        return ResponseEntity.ok().cacheControl(PUBLIC_MINUTE).body(storefront.products(slug, query, category, page));
    }

    /**
     * Shows one product of a storefront.
     *
     * @param slug the name of the storefront in its address
     * @param id the product
     * @return the product with the text of its page
     */
    @GetMapping("/public/storefronts/{slug}/products/{id}")
    ResponseEntity<PublicViews.Product> product(@PathVariable String slug, @PathVariable UUID id) {
        return ResponseEntity.ok().cacheControl(PUBLIC_MINUTE).body(storefront.product(slug, id));
    }

    /**
     * Lists the products of a storefront for its sitemap.
     *
     * @param slug the name of the storefront in its address
     * @return the product ids and when each last changed
     */
    @GetMapping("/public/storefronts/{slug}/sitemap")
    ResponseEntity<List<PublicViews.SitemapEntry>> sitemap(@PathVariable String slug) {
        return ResponseEntity.ok().cacheControl(PUBLIC_MINUTE).body(storefront.sitemap(slug));
    }

    @ExceptionHandler(StorefrontNotFoundException.class)
    ResponseEntity<ProblemDetail> notFound(StorefrontNotFoundException notFound) {
        return problem(HttpStatus.NOT_FOUND, "storefront_not_found", "No storefront is open under that address.");
    }

    @ExceptionHandler({PublishedProductNotFoundException.class, MethodArgumentTypeMismatchException.class})
    ResponseEntity<ProblemDetail> productNotFound(RuntimeException notFound) {
        return problem(HttpStatus.NOT_FOUND, "product_not_found", "The storefront has no such product.");
    }

    @ExceptionHandler(TooManyRequestsException.class)
    ResponseEntity<ProblemDetail> tooMany(TooManyRequestsException tooMany) {
        return problem(HttpStatus.TOO_MANY_REQUESTS, "too_many_requests", "Too many requests. Try again in a minute.");
    }

    private static ResponseEntity<ProblemDetail> problem(HttpStatus status, String code, String detail) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, detail);
        problem.setProperty("code", code);
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore())
                .contentType(MediaType.APPLICATION_PROBLEM_JSON).body(problem);
    }
}
