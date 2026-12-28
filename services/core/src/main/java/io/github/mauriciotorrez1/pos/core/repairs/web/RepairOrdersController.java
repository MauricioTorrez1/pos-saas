package io.github.mauriciotorrez1.pos.core.repairs.web;

import io.github.mauriciotorrez1.pos.core.repairs.RepairOrderQueries;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * {@code /repairs}: the repair orders as the owner and the manager read them in the panel (ADR 0167). The registers keep
 * receiving and changing them through the sync; this controller only reads.
 */
@RestController
class RepairOrdersController {

    private final RepairOrderQueries orders;

    RepairOrdersController(RepairOrderQueries orders) {
        this.orders = orders;
    }

    /**
     * Searches the orders by folio, customer name or phone digits, newest first.
     *
     * @param q    what was typed; omitted for every order
     * @param page the page, from 0
     * @param size orders per page, from 1 to 100
     * @return the page
     */
    @GetMapping("/repairs")
    RepairOrderQueries.OrderPage list(@RequestParam(required = false) String q, @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size) {
        try {
            return orders.search(q, page, size);
        } catch (IllegalArgumentException invalid) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, invalid.getMessage());
        }
    }

    /**
     * Reads one order.
     *
     * @param orderId the order
     * @return the order, or 404 if the business has none with that id
     */
    @GetMapping("/repairs/{orderId}")
    RepairOrderQueries.OrderDetail get(@PathVariable UUID orderId) {
        return orders.get(orderId).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
    }
}
