package io.github.mauriciotorrez1.pos.core.storefront;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/** What the web order endpoints receive and answer (ADR 0162). Money in cents, prices in e4, quantities in milli. */
final class OrderViews {

    private OrderViews() {
    }

    /**
     * How a storefront takes orders, as a visitor sees it before checking out.
     *
     * @param pickupEnabled whether the buyer may pick the order up at the business
     * @param deliveryEnabled whether the business delivers
     * @param deliveryFeeCents what delivery costs, in cents
     * @param deliveryArea where the business delivers, or {@code null}
     * @param reservationMinutes how long an order holds its stock while it waits for payment
     */
    record Checkout(boolean pickupEnabled, boolean deliveryEnabled, long deliveryFeeCents, String deliveryArea,
                    int reservationMinutes) {
    }

    /**
     * One product of an order being placed.
     *
     * @param productId the product
     * @param quantityMilli how much, in thousandths of its base unit; pieces are whole
     */
    record LineRequest(UUID productId, long quantityMilli) {
    }

    /**
     * An order being placed. The prices come from the catalog, never from here.
     *
     * @param lines what to order, at most {@value WebOrderPlacement#MAX_LINES} products
     * @param fulfilment {@code pickup} or {@code delivery}
     * @param contactName who orders
     * @param contactPhone a phone to reach them, 10 to 15 digits
     * @param contactEmail an email, or {@code null}
     * @param deliveryAddress where to deliver; required for delivery
     * @param notes anything else for the business, or {@code null}
     * @param challenge the bot challenge as issued
     * @param solution its solution
     */
    record PlaceOrderRequest(List<LineRequest> lines, String fulfilment, String contactName, String contactPhone,
                             String contactEmail, String deliveryAddress, String notes, String challenge,
                             String solution) {
    }

    /**
     * A line of an order, as the buyer and the owner see it.
     *
     * @param productId the product
     * @param name its name when ordered
     * @param unit its base unit
     * @param unitPriceE4 its price with VAT when ordered
     * @param quantityMilli how much
     * @param lineTotalCents the amount of the line, rounded half up (ADR 0011)
     */
    record Line(UUID productId, String name, String unit, long unitPriceE4, long quantityMilli, long lineTotalCents) {
    }

    /**
     * An order as the buyer sees it: no phone, email or address, which only the business needs.
     *
     * @param id the order
     * @param status {@code awaiting_payment}, {@code paid}, {@code expired} or {@code cancelled}
     * @param fulfilment {@code pickup} or {@code delivery}
     * @param contactName who ordered
     * @param lines what was ordered
     * @param subtotalCents the sum of the lines
     * @param deliveryFeeCents what delivery costs
     * @param totalCents what to pay
     * @param placedAt when it was placed
     * @param expiresAt until when its stock is held unless paid
     * @param paymentUrl where to pay, or {@code null} while the business takes payment another way
     */
    record PublicOrder(UUID id, String status, String fulfilment, String contactName, List<Line> lines,
                       long subtotalCents, long deliveryFeeCents, long totalCents, Instant placedAt, Instant expiresAt,
                       String paymentUrl) {
    }

    /**
     * An order in the owner's list.
     *
     * @param id the order
     * @param status its state
     * @param fulfilment {@code pickup} or {@code delivery}
     * @param contactName who ordered
     * @param contactPhone their phone
     * @param totalCents what to pay
     * @param lineCount how many products
     * @param placedAt when it was placed
     * @param expiresAt until when its stock is held unless paid
     */
    record Summary(UUID id, String status, String fulfilment, String contactName, String contactPhone, long totalCents,
                   int lineCount, Instant placedAt, Instant expiresAt) {
    }

    /**
     * A reservation of an order, as the owner sees it.
     *
     * @param id the reservation
     * @param productId the product
     * @param productName its name when ordered
     * @param quantityMilli how much it holds
     * @param expiresAt when it lapses unless the order is paid
     * @param state {@code active}, {@code released} or {@code lapsed} (expired but not swept yet)
     * @param releaseReason {@code expired}, {@code cancelled} or {@code fulfilled}, or {@code null}
     * @param releasedAt when it was released, or {@code null}
     */
    record Reservation(UUID id, UUID productId, String productName, long quantityMilli, Instant expiresAt, String state,
                       String releaseReason, Instant releasedAt) {
    }

    /**
     * An order with everything the owner needs to serve it.
     *
     * @param summary its list fields
     * @param contactEmail the buyer's email, or {@code null}
     * @param deliveryAddress where to deliver, or {@code null}
     * @param notes the buyer's notes, or {@code null}
     * @param lines what was ordered
     * @param reservations the stock it holds or held
     * @param subtotalCents the sum of the lines
     * @param deliveryFeeCents what delivery costs
     * @param paymentProvider who takes the payment
     * @param paymentReference its reference there, or {@code null}
     * @param paidAt when it was paid, or {@code null}
     * @param closedAt when it expired or was cancelled, or {@code null}
     * @param sale the sale the paid order became (F3-06), or {@code null} while it has none
     */
    record Detail(Summary summary, String contactEmail, String deliveryAddress, String notes, List<Line> lines,
                  List<Reservation> reservations, long subtotalCents, long deliveryFeeCents, String paymentProvider,
                  String paymentReference, Instant paidAt, Instant closedAt, SaleLink sale) {
    }

    /**
     * The sale of a paid order, enough for the panel to name it and link to it (ADR 0165).
     *
     * @param id the sale, which is the id of the order
     * @param registerCode the code of the register of the online shop
     * @param folio its folio within that register
     * @param businessDate the day it counts on
     * @param totalCents what it charged; the goods, without the delivery fee
     */
    record SaleLink(UUID id, String registerCode, long folio, LocalDate businessDate, long totalCents) {
    }

    /**
     * How the storefront takes orders, as the owner sets it.
     *
     * @param reservationMinutes how long an order holds its stock, 5 to 1,440
     * @param pickupEnabled whether the buyer may pick it up
     * @param deliveryEnabled whether the business delivers
     * @param deliveryFeeCents what delivery costs, up to $100,000
     * @param deliveryArea where it delivers, or {@code null}
     */
    record OrderSettings(int reservationMinutes, boolean pickupEnabled, boolean deliveryEnabled, long deliveryFeeCents,
                         String deliveryArea) {

        /** What a storefront has until the owner changes it: 30 minutes, pickup only, free delivery when turned on. */
        static final OrderSettings DEFAULT = new OrderSettings(30, true, false, 0, null);
    }
}
