package io.github.mauriciotorrez1.pos.core.storefront;

import io.github.mauriciotorrez1.pos.core.branches.BranchStock;
import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.TooManyRequestsException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.ChallengeFailedException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.IdempotencyConflictException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.InvalidOrderException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.OrderNotFoundException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.OrdersBusyException;
import io.github.mauriciotorrez1.pos.core.storefront.WebOrderFailures.StockUnavailableException;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.money.LineAmount;
import io.github.mauriciotorrez1.pos.money.MoneyException;
import io.github.mauriciotorrez1.pos.money.Quantity;
import io.github.mauriciotorrez1.pos.money.Unit;
import io.github.mauriciotorrez1.pos.money.UnitPrice;
import io.github.mauriciotorrez1.pos.ratelimit.AttemptLimiter;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Places the orders of the public storefront and shows them to the buyer (F3-03, F3-04, ADR 0162). The prices come
 * from the catalog, never from the visitor. Every checkout locks the products it orders, so two orders for the last
 * piece are served one after the other: the second sees the first's reservation and is refused. What the web can
 * still offer is the stock on hand, minus the safety margin, minus the active reservations; nothing here writes to
 * the inventory ledger.
 */
@Service
class WebOrderPlacement {

    /** The most products one order holds. */
    static final int MAX_LINES = 30;
    /** The most one line asks for: 9,999 units of its base unit. */
    static final long MAX_QUANTITY_MILLI = 9_999_000L;
    /** The most orders a storefront keeps waiting for payment at once, so nobody can hold its whole stock. */
    static final int MAX_OPEN_ORDERS = 100;

    private static final Logger LOG = LoggerFactory.getLogger(WebOrderPlacement.class);
    private static final Pattern PHONE_DIGITS = Pattern.compile("^[0-9]{10,15}$");
    private static final Pattern EMAIL = Pattern.compile("^[^\\s@]+@[^\\s@]+$");

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final PublicStorefront storefront;
    private final BranchStock stock;
    private final StockReservations reservations;
    private final WebOrderReader reader;
    private final PaymentGateway payments;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final AttemptLimiter total;
    private final AttemptLimiter perStorefront;
    private final AttemptLimiter lookups;

    WebOrderPlacement(JdbcTemplate jdbc, TransactionTemplate transaction, PublicStorefront storefront,
            BranchStock stock, StockReservations reservations, WebOrderReader reader, PaymentGateway payments,
            ApplicationEventPublisher events, Clock clock,
            @Value("${storefront.orders-per-minute:120}") int ordersPerMinute,
            @Value("${storefront.orders-per-minute-per-storefront:20}") int ordersPerStorefront,
            @Value("${storefront.order-lookups-per-minute-per-storefront:120}") int lookupsPerStorefront) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.storefront = storefront;
        this.stock = stock;
        this.reservations = reservations;
        this.reader = reader;
        this.payments = payments;
        this.events = events;
        this.clock = clock;
        this.total = new AttemptLimiter(ordersPerMinute, Duration.ofMinutes(1), clock);
        this.perStorefront = new AttemptLimiter(ordersPerStorefront, Duration.ofMinutes(1), clock);
        this.lookups = new AttemptLimiter(lookupsPerStorefront, Duration.ofMinutes(1), clock);
    }

    /**
     * A placed order.
     *
     * @param order the order as the buyer sees it
     * @param replayed whether the idempotency key had already placed it
     */
    record Placed(OrderViews.PublicOrder order, boolean replayed) {
    }

    /** An order request after its fields were checked and its lines merged by product. */
    private record Checked(Map<UUID, Long> lines, String fulfilment, String contactName, String contactPhone,
                           String contactEmail, String deliveryAddress, String notes, String fingerprint) {
    }

    /** A product as the checkout needs it. */
    private record Offered(UUID id, String name, Unit unit, long unitPriceE4, Long ownMarginMilli) {
    }

    /** The order settings of the storefront. */
    private record Terms(int reservationMinutes, boolean pickupEnabled, boolean deliveryEnabled, long deliveryFeeCents) {
    }

    /**
     * Places an order, or returns the one its idempotency key already placed.
     *
     * @param slug the storefront
     * @param idempotencyKey a UUIDv7 the panel keeps for this checkout, so a retry never places a second order
     * @param request what to order and who orders it
     * @param botCheck redeems the solved challenge; only asked when a new order is about to be placed
     * @return the order and whether it was a replay
     * @throws InvalidOrderException when a field is missing or out of range
     * @throws ChallengeFailedException when the bot check fails
     * @throws StockUnavailableException when a product is no longer offered or not enough is left
     * @throws IdempotencyConflictException when the key placed a different order
     * @throws OrdersBusyException when the storefront has too many orders waiting
     * @throws TooManyRequestsException when the checkouts exceed the limits
     */
    Placed place(String slug, UUID idempotencyKey, OrderViews.PlaceOrderRequest request, BooleanSupplier botCheck) {
        if (idempotencyKey == null || idempotencyKey.version() != 7) {
            throw new InvalidOrderException("idempotencyKey");
        }
        Checked checked = check(request);
        PublicStorefront.Opened opened = TenantContext.callWithout(() -> storefront.open(slug));
        return TenantContext.callAs(opened.tenantId(), () -> {
            Optional<Placed> replay = replay(idempotencyKey, checked);
            if (replay.isPresent()) {
                return replay.get();
            }
            if (!total.tryAcquire("all") || !perStorefront.tryAcquire(opened.slug())) {
                throw new TooManyRequestsException();
            }
            if (!botCheck.getAsBoolean()) {
                throw new ChallengeFailedException();
            }
            Instant now = clock.instant();
            UUID orderId;
            try {
                orderId = transaction.execute(status -> insert(opened, idempotencyKey, checked, now));
            } catch (DuplicateKeyException sameKeyAtOnce) {
                // Another request with this key committed first: answer with its order.
                return replay(idempotencyKey, checked).orElseThrow(() -> sameKeyAtOnce);
            }
            startPayment(opened.tenantId(), orderId);
            return new Placed(publicOrder(orderId), false);
        });
    }

    /**
     * Shows an order to the buyer.
     *
     * @param slug the storefront
     * @param orderId the order
     * @return the order without the contact data
     * @throws OrderNotFoundException when the storefront has no such order
     */
    OrderViews.PublicOrder order(String slug, UUID orderId) {
        PublicStorefront.Opened opened = TenantContext.callWithout(() -> storefront.open(slug));
        if (!lookups.tryAcquire(opened.slug())) {
            throw new TooManyRequestsException();
        }
        return TenantContext.callAs(opened.tenantId(), () -> publicOrder(orderId));
    }

    private OrderViews.PublicOrder publicOrder(UUID orderId) {
        OrderViews.PublicOrder found = transaction.execute(status -> reader.find(orderId, clock.instant())
                .map(reader::toPublic).orElse(null));
        if (found == null) {
            throw new OrderNotFoundException();
        }
        return found;
    }

    private Optional<Placed> replay(UUID idempotencyKey, Checked checked) {
        List<Map.Entry<UUID, String>> existing = transaction.execute(status -> jdbc.query(
                "SELECT id, request_fingerprint FROM web_order WHERE idempotency_key = ?",
                (rs, row) -> Map.entry(rs.getObject("id", UUID.class), rs.getString("request_fingerprint")),
                idempotencyKey));
        if (existing == null || existing.isEmpty()) {
            return Optional.empty();
        }
        if (!existing.getFirst().getValue().equals(checked.fingerprint())) {
            throw new IdempotencyConflictException();
        }
        return Optional.of(new Placed(publicOrder(existing.getFirst().getKey()), true));
    }

    /** Runs pinned to the storefront's business, inside one transaction. */
    private UUID insert(PublicStorefront.Opened opened, UUID idempotencyKey, Checked checked, Instant now) {
        Terms terms = terms();
        if ("pickup".equals(checked.fulfilment()) ? !terms.pickupEnabled() : !terms.deliveryEnabled()) {
            throw new InvalidOrderException("fulfilment");
        }
        Integer open = jdbc.queryForObject(
                "SELECT count(*) FROM web_order WHERE status = 'awaiting_payment' AND expires_at > ?", Integer.class,
                Timestamp.from(now));
        if (open != null && open >= MAX_OPEN_ORDERS) {
            throw new OrdersBusyException();
        }
        List<UUID> productIds = List.copyOf(checked.lines().keySet());
        reservations.lock(opened.tenantId(), productIds);
        Map<UUID, Offered> offered = offered(productIds);
        List<UUID> missing = productIds.stream().filter(id -> !offered.containsKey(id)).toList();
        if (!missing.isEmpty()) {
            throw new StockUnavailableException("product_unavailable", missing);
        }
        Map<UUID, Long> onHand = stock.onHandMilli(productIds);
        Map<UUID, Long> reserved = reservations.activeMilli(productIds, now);
        List<UUID> shortOfStock = new ArrayList<>();
        List<OrderViews.Line> lines = new ArrayList<>();
        long subtotal = 0;
        for (UUID productId : productIds) {
            Offered product = offered.get(productId);
            long wanted = checked.lines().get(productId);
            Quantity quantity;
            try {
                quantity = new Quantity(wanted, product.unit());
            } catch (MoneyException fractionalPiece) {
                throw new InvalidOrderException("quantityMilli");
            }
            long margin = product.ownMarginMilli() == null ? opened.safetyMarginMilli() : product.ownMarginMilli();
            long free = onHand.get(productId) - reserved.get(productId) - margin;
            if (wanted > free) {
                shortOfStock.add(productId);
                continue;
            }
            long lineTotal = LineAmount.of(new UnitPrice(product.unitPriceE4()), quantity).cents();
            subtotal = Math.addExact(subtotal, lineTotal);
            lines.add(new OrderViews.Line(productId, product.name(), product.unit().code(), product.unitPriceE4(),
                    wanted, lineTotal));
        }
        if (!shortOfStock.isEmpty()) {
            throw new StockUnavailableException("insufficient_stock", shortOfStock);
        }
        if (subtotal <= 0) {
            throw new InvalidOrderException("lines");
        }
        long fee = "delivery".equals(checked.fulfilment()) ? terms.deliveryFeeCents() : 0;
        UUID orderId = Uuid7.next();
        Instant expiresAt = now.plus(Duration.ofMinutes(terms.reservationMinutes()));
        jdbc.update("""
                INSERT INTO web_order (id, idempotency_key, request_fingerprint, fulfilment, contact_name, contact_phone,
                                       contact_email, delivery_address, notes, subtotal_cents, delivery_fee_cents,
                                       total_cents, payment_provider, placed_at, expires_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, orderId, idempotencyKey, checked.fingerprint(), checked.fulfilment(), checked.contactName(),
                checked.contactPhone(), checked.contactEmail(), checked.deliveryAddress(), checked.notes(), subtotal,
                fee, Math.addExact(subtotal, fee), payments.provider(), Timestamp.from(now), Timestamp.from(expiresAt));
        int position = 1;
        for (OrderViews.Line line : lines) {
            UUID lineId = Uuid7.next();
            jdbc.update("""
                    INSERT INTO web_order_line (id, order_id, position, product_id, product_name, unit, unit_price_e4,
                                                quantity_milli, line_total_cents)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """, lineId, orderId, position++, line.productId(), line.name(), line.unit(), line.unitPriceE4(),
                    line.quantityMilli(), line.lineTotalCents());
            jdbc.update("""
                    INSERT INTO stock_reservation (id, order_id, line_id, product_id, quantity_milli, expires_at, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """, Uuid7.next(), orderId, lineId, line.productId(), line.quantityMilli(),
                    Timestamp.from(expiresAt), Timestamp.from(now));
        }
        events.publishEvent(new WebOrderEvent.Placed(Uuid7.next(), opened.tenantId(), WebOrderEvent.SCHEMA_VERSION,
                orderId, Math.addExact(subtotal, fee), expiresAt));
        return orderId;
    }

    private Terms terms() {
        return jdbc.queryForObject("""
                SELECT reservation_minutes, pickup_enabled, delivery_enabled, delivery_fee_cents FROM storefront_setting
                """, (rs, row) -> new Terms(rs.getInt("reservation_minutes"), rs.getBoolean("pickup_enabled"),
                rs.getBoolean("delivery_enabled"), rs.getLong("delivery_fee_cents")));
    }

    private Map<UUID, Offered> offered(List<UUID> productIds) {
        Map<UUID, Offered> offered = new LinkedHashMap<>();
        jdbc.query("SELECT p.id, p.name, p.unit, p.unit_price_e4, sp.safety_margin_milli " + PublicStorefront.VISIBLE
                        + " AND p.id = ANY (CAST(string_to_array(?, ',') AS uuid[]))",
                rs -> {
                    long margin = rs.getLong("safety_margin_milli");
                    // wasNull speaks of the last column read, so it is asked right away.
                    Long ownMargin = rs.wasNull() ? null : margin;
                    UUID id = rs.getObject("id", UUID.class);
                    offered.put(id, new Offered(id, rs.getString("name"), Unit.fromCode(rs.getString("unit")),
                            rs.getLong("unit_price_e4"), ownMargin));
                }, String.join(",", productIds.stream().map(UUID::toString).toList()));
        return offered;
    }

    /**
     * Opens the payment once the order committed, outside the transaction, so a slow provider never holds the locks
     * of the stock. A failure leaves the order awaiting payment without a reference; it then simply expires.
     */
    private void startPayment(UUID tenantId, UUID orderId) {
        try {
            OrderViews.PublicOrder order = publicOrder(orderId);
            PaymentGateway.PaymentStart started = payments.start(new PaymentGateway.PaymentRequest(tenantId, orderId,
                    order.totalCents(), order.expiresAt()));
            String url = started.checkoutUrl() == null ? null : started.checkoutUrl().toString();
            transaction.executeWithoutResult(status -> jdbc.update("""
                    UPDATE web_order SET payment_reference = ?, payment_url = ?
                     WHERE id = ? AND payment_reference IS NULL AND status = 'awaiting_payment'
                    """, started.reference(), url, orderId));
        } catch (RuntimeException failure) {
            LOG.warn("Could not open the payment of a web order: {}", failure.getClass().getName());
        }
    }

    private static Checked check(OrderViews.PlaceOrderRequest request) {
        if (request == null || request.lines() == null || request.lines().isEmpty()) {
            throw new InvalidOrderException("lines");
        }
        Map<UUID, Long> lines = new LinkedHashMap<>();
        for (OrderViews.LineRequest line : request.lines()) {
            if (line == null || line.productId() == null || line.quantityMilli() <= 0
                    || line.quantityMilli() > MAX_QUANTITY_MILLI) {
                throw new InvalidOrderException("quantityMilli");
            }
            long merged = lines.merge(line.productId(), line.quantityMilli(), Math::addExact);
            if (merged > MAX_QUANTITY_MILLI) {
                throw new InvalidOrderException("quantityMilli");
            }
        }
        if (lines.size() > MAX_LINES) {
            throw new InvalidOrderException("lines");
        }
        String fulfilment = request.fulfilment();
        if (!"pickup".equals(fulfilment) && !"delivery".equals(fulfilment)) {
            throw new InvalidOrderException("fulfilment");
        }
        String name = text(request.contactName(), 80, "contactName");
        if (name == null) {
            throw new InvalidOrderException("contactName");
        }
        String phone = request.contactPhone() == null ? "" : request.contactPhone().replaceAll("\\D", "");
        if (!PHONE_DIGITS.matcher(phone).matches()) {
            throw new InvalidOrderException("contactPhone");
        }
        String email = text(request.contactEmail(), 120, "contactEmail");
        if (email != null && !EMAIL.matcher(email).matches()) {
            throw new InvalidOrderException("contactEmail");
        }
        String address = text(request.deliveryAddress(), 300, "deliveryAddress");
        if ("delivery".equals(fulfilment) && address == null) {
            throw new InvalidOrderException("deliveryAddress");
        }
        if ("pickup".equals(fulfilment)) {
            address = null;
        }
        String notes = text(request.notes(), 500, "notes");
        return new Checked(Collections.unmodifiableMap(lines), fulfilment, name, phone, email, address, notes,
                fingerprint(lines, fulfilment, name, phone, email, address, notes));
    }

    private static String text(String value, int max, String field) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String stripped = value.strip();
        if (stripped.length() > max) {
            throw new InvalidOrderException(field);
        }
        return stripped;
    }

    /** A hash of everything the order asks for, in a fixed order, to tell a retry from a different order. */
    private static String fingerprint(Map<UUID, Long> lines, String... fields) {
        StringBuilder canonical = new StringBuilder();
        lines.entrySet().stream().sorted(Map.Entry.comparingByKey())
                .forEach(line -> canonical.append(line.getKey()).append('=').append(line.getValue()).append(';'));
        for (String field : fields) {
            canonical.append('|').append(field == null ? "" : field.length() + ":" + field);
        }
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(canonical.toString().getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException unavailable) {
            throw new IllegalStateException("SHA-256 is not available", unavailable);
        }
    }
}
