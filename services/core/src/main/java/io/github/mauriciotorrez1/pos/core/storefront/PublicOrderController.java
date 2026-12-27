package io.github.mauriciotorrez1.pos.core.storefront;

import io.github.mauriciotorrez1.pos.core.invoicing.ProofOfWork;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.StorefrontNotFoundException;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.TooManyRequestsException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.ChallengeFailedException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.IdempotencyConflictException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.InvalidOrderException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.OrderNotFoundException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.OrdersBusyException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.StockUnavailableException;
import java.time.Duration;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

/**
 * The public checkout of a storefront (F3-03, F3-04, ADR 0162). No session: a bot challenge solved in the browser,
 * an {@code Idempotency-Key} and the limits of the storefront protect it. Only the checkout options may be cached;
 * every order answer is {@code no-store}.
 */
@RestController
class PublicOrderController {

    private static final String IDEMPOTENCY_KEY = "Idempotency-Key";
    private static final CacheControl PUBLIC_MINUTE = CacheControl.maxAge(Duration.ofMinutes(1)).cachePublic();

    private final PublicStorefront storefront;
    private final WebOrderPlacement placement;
    private final ProofOfWork proofOfWork;

    PublicOrderController(PublicStorefront storefront, WebOrderPlacement placement, ProofOfWork proofOfWork) {
        this.storefront = storefront;
        this.placement = placement;
        this.proofOfWork = proofOfWork;
    }

    /**
     * Tells how the storefront takes orders.
     *
     * @param slug the storefront
     * @return pickup, delivery, its fee and area, and how long an order holds its stock
     */
    @GetMapping("/public/storefronts/{slug}/checkout")
    ResponseEntity<OrderViews.Checkout> checkout(@PathVariable String slug) {
        return ResponseEntity.ok().cacheControl(PUBLIC_MINUTE).body(storefront.checkout(slug));
    }

    /**
     * Hands out a bot challenge for the checkout.
     *
     * @return the challenge and how many leading zero bits its hash needs
     */
    @GetMapping("/public/storefronts/{slug}/orders/challenge")
    ResponseEntity<ProofOfWork.Challenge> challenge(@PathVariable String slug) {
        return noStore(HttpStatus.OK).body(proofOfWork.issue());
    }

    /**
     * Places an order and reserves its stock until it is paid or expires.
     *
     * @param slug the storefront
     * @param idempotencyKey a UUIDv7 kept for this checkout; a retry with it returns the same order
     * @param request what to order, who orders it, and the solved challenge
     * @return 201 with the new order, or 200 with the one the key already placed
     */
    @PostMapping(path = "/public/storefronts/{slug}/orders", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<OrderViews.PublicOrder> place(@PathVariable String slug,
            @RequestHeader(name = IDEMPOTENCY_KEY, required = false) String idempotencyKey,
            @RequestBody OrderViews.PlaceOrderRequest request) {
        WebOrderPlacement.Placed placed = placement.place(slug, parseKey(idempotencyKey), request,
                () -> request != null && proofOfWork.redeem(request.challenge(), request.solution()));
        return noStore(placed.replayed() ? HttpStatus.OK : HttpStatus.CREATED).body(placed.order());
    }

    /**
     * Shows an order to the buyer: its lines, total, state and until when it holds its stock.
     *
     * @param slug the storefront
     * @param id the order
     * @return the order without contact data
     */
    @GetMapping("/public/storefronts/{slug}/orders/{id}")
    ResponseEntity<OrderViews.PublicOrder> order(@PathVariable String slug, @PathVariable UUID id) {
        return noStore(HttpStatus.OK).body(placement.order(slug, id));
    }

    private static UUID parseKey(String text) {
        try {
            return text == null ? null : UUID.fromString(text.strip());
        } catch (IllegalArgumentException malformed) {
            return null;
        }
    }

    @ExceptionHandler(StorefrontNotFoundException.class)
    ResponseEntity<ProblemDetail> storefrontNotFound(StorefrontNotFoundException notFound) {
        return problem(HttpStatus.NOT_FOUND, "storefront_not_found", "No storefront is open under that address.");
    }

    @ExceptionHandler({OrderNotFoundException.class, MethodArgumentTypeMismatchException.class})
    ResponseEntity<ProblemDetail> orderNotFound(RuntimeException notFound) {
        return problem(HttpStatus.NOT_FOUND, "order_not_found", "The storefront has no such order.");
    }

    @ExceptionHandler(InvalidOrderException.class)
    ResponseEntity<ProblemDetail> invalid(InvalidOrderException invalid) {
        ResponseEntity<ProblemDetail> answer = problem(HttpStatus.UNPROCESSABLE_CONTENT, "invalid_order",
                "A field of the order is missing or out of range. Nothing was ordered.");
        answer.getBody().setProperty("field", invalid.field());
        return answer;
    }

    @ExceptionHandler(StockUnavailableException.class)
    ResponseEntity<ProblemDetail> unavailable(StockUnavailableException unavailable) {
        ResponseEntity<ProblemDetail> answer = problem(HttpStatus.CONFLICT, unavailable.code(),
                "Some products cannot be ordered as asked. Nothing was ordered.");
        answer.getBody().setProperty("productIds", unavailable.productIds());
        return answer;
    }

    @ExceptionHandler(IdempotencyConflictException.class)
    ResponseEntity<ProblemDetail> conflict(IdempotencyConflictException conflict) {
        return problem(HttpStatus.CONFLICT, "idempotency_conflict", "That key already placed a different order.");
    }

    @ExceptionHandler(ChallengeFailedException.class)
    ResponseEntity<ProblemDetail> challengeFailed(ChallengeFailedException failed) {
        return problem(HttpStatus.FORBIDDEN, "challenge_failed", "The bot check failed or expired. Try again.");
    }

    @ExceptionHandler({TooManyRequestsException.class, OrdersBusyException.class,
            ProofOfWork.TooManyRequestsException.class})
    ResponseEntity<ProblemDetail> tooMany(RuntimeException tooMany) {
        return problem(HttpStatus.TOO_MANY_REQUESTS, "too_many_requests", "Too many orders right now. Try again soon.");
    }

    private static ResponseEntity.BodyBuilder noStore(HttpStatus status) {
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore());
    }

    private static ResponseEntity<ProblemDetail> problem(HttpStatus status, String code, String detail) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, detail);
        problem.setProperty("code", code);
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore())
                .contentType(MediaType.APPLICATION_PROBLEM_JSON).body(problem);
    }
}
