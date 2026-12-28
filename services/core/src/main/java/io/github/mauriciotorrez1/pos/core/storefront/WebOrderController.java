package io.github.mauriciotorrez1.pos.core.storefront;

import io.github.mauriciotorrez1.pos.core.identity.AppUser;
import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import io.github.mauriciotorrez1.pos.core.sales.WebSales;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.InvalidStorefrontException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.OrderClosedException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.OrderNotFoundException;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.server.ResponseStatusException;

/**
 * {@code /storefront/orders} and {@code /storefront/order-settings}: the owner's side of the web orders (ADR 0162),
 * behind {@code storefront.manage} like the rest of the storefront.
 */
@RestController
class WebOrderController {

    private final WebOrderAdmin admin;
    private final UserDirectory directory;

    WebOrderController(WebOrderAdmin admin, UserDirectory directory) {
        this.admin = admin;
        this.directory = directory;
    }

    /**
     * Reads how the storefront takes orders.
     *
     * @return the reservation time, pickup, delivery and its fee
     */
    @GetMapping("/storefront/order-settings")
    OrderViews.OrderSettings settings() {
        return admin.settings();
    }

    /**
     * Changes how the storefront takes orders.
     *
     * @param request the new settings
     * @param jwt the token of the caller
     * @return the settings now in force
     */
    @PutMapping(path = "/storefront/order-settings", consumes = MediaType.APPLICATION_JSON_VALUE)
    OrderViews.OrderSettings changeSettings(@RequestBody OrderViews.OrderSettings request,
            @AuthenticationPrincipal Jwt jwt) {
        return admin.changeSettings(request, actor(jwt));
    }

    /**
     * Lists the web orders, newest first.
     *
     * @param status only this state
     * @param page the page, from 1
     * @return up to 50 orders
     */
    @GetMapping("/storefront/orders")
    List<OrderViews.Summary> orders(@RequestParam(required = false) String status,
            @RequestParam(defaultValue = "1") int page) {
        return admin.orders(status == null || status.isBlank() ? null : status, page);
    }

    /**
     * Shows a web order with its lines and reservations.
     *
     * @param id the order
     * @return the order
     */
    @GetMapping("/storefront/orders/{id}")
    OrderViews.Detail order(@PathVariable UUID id) {
        return admin.order(id);
    }

    /**
     * Shows the sale a paid web order became, with its VAT per line (F3-06, ADR 0165).
     *
     * @param id the order
     * @return the sale
     */
    @GetMapping("/storefront/orders/{id}/sale")
    WebSales.WebSaleView sale(@PathVariable UUID id) {
        return admin.sale(id);
    }

    /**
     * Cancels a web order that waits for payment and releases its stock.
     *
     * @param id the order
     * @param jwt the token of the caller
     * @return the order now
     */
    @PostMapping("/storefront/orders/{id}/cancel")
    OrderViews.Detail cancel(@PathVariable UUID id, @AuthenticationPrincipal Jwt jwt) {
        return admin.cancel(id, actor(jwt));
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

    @ExceptionHandler({OrderNotFoundException.class, MethodArgumentTypeMismatchException.class})
    ProblemDetail notFound(RuntimeException notFound) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.NOT_FOUND, "There is no such web order.");
        problem.setProperty("code", "order_not_found");
        return problem;
    }

    @ExceptionHandler(OrderClosedException.class)
    ProblemDetail closed(OrderClosedException closed) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.CONFLICT,
                "Only an order awaiting payment can be cancelled.");
        problem.setProperty("code", "order_closed");
        return problem;
    }
}
