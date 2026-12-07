package io.github.mauriciotorrez1.pos.core.receivables.web;

import io.github.mauriciotorrez1.pos.core.receivables.AccountReports;
import java.time.Clock;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * The reports of the accounts of customers (F2-10, ADR 0091): the aging of balances and the statement of one customer.
 * The owner and the manager read them; the permission table checks it.
 */
@RestController
class ReceivablesController {

    /** A statement shows the last 90 days unless the caller asks for another period. */
    static final int DEFAULT_STATEMENT_DAYS = 90;

    private final AccountReports reports;
    private final Clock clock;

    ReceivablesController(AccountReports reports, Clock clock) {
        this.reports = reports;
        this.clock = clock;
    }

    /**
     * Reads what every customer owes, by age: 0 to 30, 31 to 60, 61 to 90 and more than 90 days.
     *
     * @param asOf the day to count the ages to, as {@code yyyy-MM-dd}; today in the store by default
     * @return the customers who owe, the largest balance first, with the totals
     */
    @GetMapping("/receivables/aging")
    AccountReports.Aging aging(@RequestParam(required = false) String asOf) {
        return reports.aging(asOf == null ? today() : day(asOf, "asOf"));
    }

    /**
     * Reads the statement of a customer: what they owed before, every movement with its balance, and what they owe now
     * by age.
     *
     * @param id   the customer
     * @param from the first day, {@code yyyy-MM-dd}; 90 days ago by default
     * @param to   the last day; today by default
     * @return the statement, or 404
     */
    @GetMapping("/customers/{id}/statement")
    AccountReports.Statement statement(@PathVariable UUID id, @RequestParam(required = false) String from,
                                       @RequestParam(required = false) String to) {
        LocalDate today = today();
        LocalDate last = to == null ? today : day(to, "to");
        LocalDate first = from == null ? last.minusDays(DEFAULT_STATEMENT_DAYS) : day(from, "from");
        try {
            return reports.statement(id, first, last, today)
                    .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "The customer does not exist"));
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        }
    }

    private LocalDate today() {
        return LocalDate.now(clock.withZone(AccountReports.STORE_ZONE));
    }

    private static LocalDate day(String text, String name) {
        try {
            return LocalDate.parse(text);
        } catch (DateTimeParseException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, name + " must be a day as yyyy-MM-dd");
        }
    }
}
