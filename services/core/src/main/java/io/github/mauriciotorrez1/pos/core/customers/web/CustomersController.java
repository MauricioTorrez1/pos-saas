package io.github.mauriciotorrez1.pos.core.customers.web;

import io.github.mauriciotorrez1.pos.core.customers.Customer;
import io.github.mauriciotorrez1.pos.core.customers.CustomerDirectory;
import io.github.mauriciotorrez1.pos.core.customers.CustomerDraft;
import io.github.mauriciotorrez1.pos.core.customers.CustomerFieldError;
import io.github.mauriciotorrez1.pos.core.customers.CustomerFiscal;
import io.github.mauriciotorrez1.pos.core.customers.CustomerHistory;
import io.github.mauriciotorrez1.pos.core.customers.InvalidCustomerException;
import io.github.mauriciotorrez1.pos.core.identity.AppUser;
import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import java.net.URI;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * The customers of the business (F2-04, F2-05). The permission table decides who calls each endpoint (ADR 0042): everyone
 * searches by name or phone, the owner and the manager read the whole customer and change it, and only the owner erases.
 */
@RestController
@RequestMapping("/customers")
class CustomersController {

    private static final String IDEMPOTENCY_KEY = "Idempotency-Key";

    private final CustomerDirectory customers;
    private final CustomerHistory history;
    private final UserDirectory users;

    CustomersController(CustomerDirectory customers, CustomerHistory history, UserDirectory users) {
        this.customers = customers;
        this.history = history;
        this.users = users;
    }

    /**
     * Searches customers by name, phone digits or exact RFC, ordered by name. The answer carries no e-mail nor fiscal data.
     *
     * @param q        what was typed; omitted for every customer
     * @param inactive whether the given-up and erased customers are listed too
     * @param page     the page, from 0
     * @param size     customers per page, from 1 to 100
     * @return the page
     */
    @GetMapping
    PageView list(@RequestParam(required = false) String q, @RequestParam(defaultValue = "false") boolean inactive,
                  @RequestParam(defaultValue = "0") int page, @RequestParam(defaultValue = "20") int size) {
        CustomerDirectory.CustomerPage result = customers.search(q, inactive, page, size);
        return new PageView(result.items(), result.page(), result.size(), result.total());
    }

    /**
     * Creates a customer. Without {@code privacyAccepted} nothing is kept. The {@code Idempotency-Key} header makes a retry
     * safe: the same key returns the customer of the first call, with 200 instead of 201.
     *
     * @param key     a UUID chosen by the caller for this creation
     * @param request the customer
     * @param jwt     the token of the caller
     * @return 201 with the customer, or 200 if the key was already used
     */
    @PostMapping
    ResponseEntity<CustomerView> create(@RequestHeader(name = IDEMPOTENCY_KEY, required = false) String key,
                                        @RequestBody CustomerRequest request, @AuthenticationPrincipal Jwt jwt) {
        CustomerDirectory.Created created = customers.create(actorOf(jwt).id(), idempotencyKey(key), request.draft(),
                Boolean.TRUE.equals(request.privacyAccepted()));
        CustomerView view = CustomerView.of(created.customer());
        if (created.replayed()) {
            return ResponseEntity.ok(view);
        }
        return ResponseEntity.created(URI.create("/customers/" + view.id())).body(view);
    }

    /**
     * Reads a whole customer, with its e-mail and fiscal data.
     *
     * @param id the customer
     * @return the customer, or 404
     */
    @GetMapping("/{id}")
    CustomerView get(@PathVariable UUID id) {
        return CustomerView.of(customers.get(id));
    }

    /**
     * Replaces the data of a customer. It needs the revision that was read: 409 if it changed meanwhile.
     *
     * @param id      the customer
     * @param request the whole customer as the form shows it, with {@code expectedRevision}
     * @param jwt     the token of the caller
     * @return the customer after the change
     */
    @PatchMapping("/{id}")
    CustomerView update(@PathVariable UUID id, @RequestBody CustomerRequest request, @AuthenticationPrincipal Jwt jwt) {
        return CustomerView.of(customers.update(actorOf(jwt).id(), id, expectedRevision(request.expectedRevision()), request.draft()));
    }

    /**
     * Erases the personal data of a customer who asked for it. It cannot be undone; the sales keep their totals.
     *
     * @param id      the customer
     * @param request the revision that was read
     * @param jwt     the token of the caller
     * @return the erased customer
     */
    @PostMapping("/{id}/erase")
    CustomerView erase(@PathVariable UUID id, @RequestBody EraseRequest request, @AuthenticationPrincipal Jwt jwt) {
        return CustomerView.of(customers.erase(actorOf(jwt).id(), id, expectedRevision(request.expectedRevision())));
    }

    /**
     * Sets what a customer may owe on credit (F2-09, ADR 0093). Only the owner may; 0 takes the credit away.
     *
     * @param id      the customer
     * @param request the new limit in cents and the revision that was read
     * @param jwt     the token of the caller
     * @return the customer after the change
     */
    @PutMapping("/{id}/credit-limit")
    CustomerView setCreditLimit(@PathVariable UUID id, @RequestBody CreditLimitRequest request, @AuthenticationPrincipal Jwt jwt) {
        if (request.creditLimitCents() == null) {
            throw invalid("creditLimitCents", "required");
        }
        return CustomerView.of(customers.setCreditLimit(actorOf(jwt).id(), id, expectedRevision(request.expectedRevision()),
                request.creditLimitCents()));
    }

    /**
     * Reads the purchases, returns and invoices of a customer, newest first.
     *
     * @param id   the customer
     * @param page the page, from 0
     * @param size entries per page, from 1 to 100
     * @return the page with the totals of the customer
     */
    @GetMapping("/{id}/history")
    CustomerHistory.Page history(@PathVariable UUID id, @RequestParam(defaultValue = "0") int page,
                                 @RequestParam(defaultValue = "20") int size) {
        return history.of(id, page, size);
    }

    private AppUser actorOf(Jwt jwt) {
        return users.findActiveBySubject(jwt.getSubject()).orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN));
    }

    private static UUID idempotencyKey(String key) {
        if (key == null || key.isBlank()) {
            throw invalid("idempotencyKey", "required");
        }
        try {
            return UUID.fromString(key.strip());
        } catch (IllegalArgumentException e) {
            throw invalid("idempotencyKey", "invalid_format");
        }
    }

    private static long expectedRevision(Long revision) {
        if (revision == null) {
            throw invalid("expectedRevision", "required");
        }
        return revision;
    }

    private static InvalidCustomerException invalid(String field, String code) {
        return new InvalidCustomerException(List.of(new CustomerFieldError(field, code)));
    }

    /** The body of a creation or a change. */
    record CustomerRequest(String name, String phone, String email, FiscalView fiscal, String notes, Boolean active,
                           Boolean privacyAccepted, Long expectedRevision) {

        CustomerDraft draft() {
            return new CustomerDraft(name, phone, email, fiscal == null ? null : fiscal.toFiscal(), notes, active);
        }
    }

    /** The body of an erasure. */
    record EraseRequest(Long expectedRevision) {
    }

    /** The body of a change of the credit limit. */
    record CreditLimitRequest(Long creditLimitCents, Long expectedRevision) {
    }

    /** The fiscal data of a customer, as the panel sends and reads it. */
    record FiscalView(String rfc, String legalName, String taxRegime, String postalCode, String cfdiUse) {

        CustomerFiscal toFiscal() {
            return new CustomerFiscal(rfc, legalName, taxRegime, postalCode, cfdiUse);
        }

        static FiscalView of(CustomerFiscal fiscal) {
            return fiscal == null ? null
                    : new FiscalView(fiscal.rfc(), fiscal.legalName(), fiscal.taxRegime(), fiscal.postalCode(), fiscal.cfdiUse());
        }
    }

    /** A whole customer. */
    record CustomerView(UUID id, String name, String phone, String email, FiscalView fiscal, String notes, boolean active,
                        boolean erased, int privacyNoticeVersion, Instant privacyAcceptedAt, long revision, Instant createdAt,
                        Instant updatedAt, long creditLimitCents) {

        static CustomerView of(Customer customer) {
            return new CustomerView(customer.id(), customer.name(), customer.phone(), customer.email(),
                    FiscalView.of(customer.fiscal()), customer.notes(), customer.active(), customer.erased(),
                    customer.privacyNoticeVersion(), customer.privacyAcceptedAt(), customer.revision(), customer.createdAt(),
                    customer.updatedAt(), customer.creditLimitCents());
        }
    }

    /** One page of a search. */
    record PageView(List<CustomerDirectory.CustomerSummary> items, int page, int size, long total) {
    }
}
