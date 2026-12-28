package io.github.mauriciotorrez1.pos.core.storefront;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.sales.WebSales;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.InvalidStorefrontException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.OrderClosedException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.OrderNotFoundException;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

/**
 * The owner's side of the web orders (ADR 0162): how the storefront takes orders, the orders with their reservations,
 * and cancelling one that waits for payment. Every change is audited.
 */
@Service
class WebOrderAdmin {

    /** How many orders a page of the owner's list shows. */
    static final int PAGE_SIZE = 50;
    /** The states the owner can filter by. */
    static final Set<String> STATES = Set.of("awaiting_payment", "paid", "expired", "cancelled");

    private static final long MAX_DELIVERY_FEE_CENTS = 10_000_000L;
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final WebOrderReader reader;
    private final AuditLog auditLog;
    private final PublicStorefront publicSide;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final WebOrderSales orderSales;

    WebOrderAdmin(JdbcTemplate jdbc, TransactionTemplate transaction, WebOrderReader reader, AuditLog auditLog,
            PublicStorefront publicSide, ApplicationEventPublisher events, Clock clock, WebOrderSales orderSales) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.reader = reader;
        this.auditLog = auditLog;
        this.publicSide = publicSide;
        this.events = events;
        this.clock = clock;
        this.orderSales = orderSales;
    }

    /**
     * Reads how the storefront takes orders.
     *
     * @return the settings, or {@link OrderViews.OrderSettings#DEFAULT} before the storefront was set up
     */
    OrderViews.OrderSettings settings() {
        List<OrderViews.OrderSettings> stored = transaction.execute(status -> jdbc.query("""
                SELECT reservation_minutes, pickup_enabled, delivery_enabled, delivery_fee_cents, delivery_area
                  FROM storefront_setting
                """, (rs, row) -> new OrderViews.OrderSettings(rs.getInt("reservation_minutes"),
                rs.getBoolean("pickup_enabled"), rs.getBoolean("delivery_enabled"), rs.getLong("delivery_fee_cents"),
                rs.getString("delivery_area"))));
        return stored == null || stored.isEmpty() ? OrderViews.OrderSettings.DEFAULT : stored.getFirst();
    }

    /**
     * Changes how the storefront takes orders. Orders already placed keep their expiry and fee.
     *
     * @param wanted the new settings
     * @param actorId the user who changes them
     * @return the settings now in force
     * @throws InvalidStorefrontException when a field is out of range, or the storefront was never set up
     */
    OrderViews.OrderSettings changeSettings(OrderViews.OrderSettings wanted, UUID actorId) {
        OrderViews.OrderSettings checked = validate(wanted);
        OrderViews.OrderSettings result = transaction.execute(status -> {
            OrderViews.OrderSettings previous = settings();
            int changed = jdbc.update("""
                    UPDATE storefront_setting
                       SET reservation_minutes = ?, pickup_enabled = ?, delivery_enabled = ?, delivery_fee_cents = ?,
                           delivery_area = ?, updated_by = ?, updated_at = now()
                    """, checked.reservationMinutes(), checked.pickupEnabled(), checked.deliveryEnabled(),
                    checked.deliveryFeeCents(), checked.deliveryArea(), actorId);
            if (changed == 0) {
                throw new InvalidStorefrontException("storefront");
            }
            if (!previous.equals(checked)) {
                auditLog.record(new AuditEntry(actorId, "storefront.order_settings.changed", "storefront_setting",
                        TenantContext.current().orElseThrow(), JSON.writeValueAsString(previous),
                        JSON.writeValueAsString(checked)));
            }
            return checked;
        });
        publicSide.forget();
        return result;
    }

    /**
     * Lists the orders of the storefront, newest first.
     *
     * @param status only this state, or {@code null} for all
     * @param page the page, from 1
     * @return up to {@value #PAGE_SIZE} orders
     */
    List<OrderViews.Summary> orders(String status, int page) {
        if (status != null && !STATES.contains(status)) {
            throw new InvalidStorefrontException("status");
        }
        int wanted = Math.clamp(page, 1, 1_000);
        return transaction.execute(state -> reader.list(status, PAGE_SIZE, (wanted - 1) * PAGE_SIZE, clock.instant()));
    }

    /**
     * Shows one order with its lines and reservations.
     *
     * @param orderId the order
     * @return the order
     * @throws OrderNotFoundException when the business has no such order
     */
    OrderViews.Detail order(UUID orderId) {
        Instant now = clock.instant();
        OrderViews.Detail detail = transaction.execute(status -> reader.find(orderId, now).map(row ->
                new OrderViews.Detail(row.summary(), row.contactEmail(), row.deliveryAddress(), row.notes(),
                        reader.lines(orderId), reader.reservations(orderId, now), row.subtotalCents(),
                        row.deliveryFeeCents(), row.paymentProvider(), row.paymentReference(), row.paidAt(),
                        row.closedAt(), saleLink(orderId))).orElse(null));
        if (detail == null) {
            throw new OrderNotFoundException();
        }
        return detail;
    }

    /**
     * Shows the sale a paid order became, with its VAT per line (F3-06, ADR 0165).
     *
     * @param orderId the order
     * @return the sale
     * @throws OrderNotFoundException when the business has no such order or the order has no sale yet
     */
    WebSales.WebSaleView sale(UUID orderId) {
        return transaction.execute(status -> orderSales.saleOf(orderId)).orElseThrow(OrderNotFoundException::new);
    }

    private OrderViews.SaleLink saleLink(UUID orderId) {
        return orderSales.saleOf(orderId).map(sale -> new OrderViews.SaleLink(sale.id(), sale.registerCode(), sale.folio(),
                sale.businessDate(), sale.totalCents())).orElse(null);
    }

    /**
     * Cancels an order that waits for payment and releases its stock.
     *
     * @param orderId the order
     * @param actorId the user who cancels it
     * @return the order now
     * @throws OrderNotFoundException when the business has no such order
     * @throws OrderClosedException when it is paid, expired or cancelled already
     */
    OrderViews.Detail cancel(UUID orderId, UUID actorId) {
        Instant now = clock.instant();
        UUID tenant = TenantContext.current().orElseThrow();
        transaction.executeWithoutResult(status -> {
            Timestamp at = Timestamp.from(now);
            List<UUID> cancelled = jdbc.queryForList("""
                    UPDATE web_order SET status = 'cancelled', closed_at = ?, cancelled_by = ?
                     WHERE id = ? AND status = 'awaiting_payment' AND expires_at > ?
                    RETURNING id
                    """, UUID.class, at, actorId, orderId, at);
            if (cancelled.isEmpty()) {
                if (reader.find(orderId, now).isEmpty()) {
                    throw new OrderNotFoundException();
                }
                throw new OrderClosedException();
            }
            jdbc.update("""
                    INSERT INTO stock_reservation_release (reservation_id, reason, released_at)
                    SELECT id, 'cancelled', ? FROM stock_reservation WHERE order_id = ?
                    ON CONFLICT DO NOTHING
                    """, at, orderId);
            auditLog.record(new AuditEntry(actorId, "storefront.order.cancelled", "web_order", orderId,
                    "{\"status\":\"awaiting_payment\"}", "{\"status\":\"cancelled\"}"));
            events.publishEvent(new WebOrderEvent.Cancelled(Uuid7.next(), tenant, WebOrderEvent.SCHEMA_VERSION,
                    orderId, actorId, now));
        });
        return order(orderId);
    }

    private static OrderViews.OrderSettings validate(OrderViews.OrderSettings wanted) {
        if (wanted == null) {
            throw new InvalidStorefrontException("orderSettings");
        }
        if (wanted.reservationMinutes() < 5 || wanted.reservationMinutes() > 1_440) {
            throw new InvalidStorefrontException("reservationMinutes");
        }
        if (!wanted.pickupEnabled() && !wanted.deliveryEnabled()) {
            throw new InvalidStorefrontException("fulfilment");
        }
        if (wanted.deliveryFeeCents() < 0 || wanted.deliveryFeeCents() > MAX_DELIVERY_FEE_CENTS) {
            throw new InvalidStorefrontException("deliveryFeeCents");
        }
        String area = wanted.deliveryArea() == null || wanted.deliveryArea().isBlank() ? null : wanted.deliveryArea().strip();
        if (area != null && area.length() > 200) {
            throw new InvalidStorefrontException("deliveryArea");
        }
        return new OrderViews.OrderSettings(wanted.reservationMinutes(), wanted.pickupEnabled(),
                wanted.deliveryEnabled(), wanted.deliveryFeeCents(), area);
    }
}
