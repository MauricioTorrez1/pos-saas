package io.github.mauriciotorrez1.pos.core.customers;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.events.CustomerErased;
import io.github.mauriciotorrez1.pos.feed.ChangePublisher;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * The customers of the current business (F2-04, ADR 0092). Every change is written with its audit entry and its
 * announcement to the registers in one transaction. The audit entry names the fields that changed and never their
 * values, because they are personal data (OWASP Logging, LFPDPPP). A customer is never deleted: it is given up or erased.
 */
@Service
public class CustomerDirectory {

    /** The privacy notice the panel and the registers show today. A new text gets a new number. */
    public static final int PRIVACY_NOTICE_VERSION = 1;
    static final int MAX_PAGE_SIZE = 100;

    private static final String COLUMNS = """
            id, name, phone, email, rfc, legal_name, tax_regime, postal_code, cfdi_use, notes, is_active, erased_at,
            privacy_notice_version, privacy_accepted_at, revision, created_at, updated_at, credit_limit_cents
            """;

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;
    private final ChangePublisher feed;
    private final JsonMapper json;
    private final ApplicationEventPublisher events;

    CustomerDirectory(JdbcTemplate jdbc, AuditLog auditLog, ChangePublisher feed, JsonMapper json, ApplicationEventPublisher events) {
        this.jdbc = jdbc;
        this.auditLog = auditLog;
        this.feed = feed;
        this.json = json;
        this.events = events;
    }

    /**
     * What a search lists: enough to pick a customer at the counter, without the fiscal data or the e-mail.
     *
     * @param id        the customer
     * @param name      the name
     * @param phone     the phone, or {@code null}
     * @param active    whether it is active
     * @param erased    whether it was erased
     * @param hasFiscal whether it has fiscal data, so the screen can say it can be invoiced
     */
    public record CustomerSummary(UUID id, String name, String phone, boolean active, boolean erased, boolean hasFiscal) {
    }

    /**
     * One page of a search.
     *
     * @param items the customers of the page, by name
     * @param page  the page, from 0
     * @param size  the size of a page
     * @param total how many customers match in all
     */
    public record CustomerPage(List<CustomerSummary> items, int page, int size, long total) {
    }

    /**
     * The result of {@link #create}: the customer, and whether this call made it or only found it again.
     *
     * @param customer the customer
     * @param replayed {@code true} if the idempotency key had already created it
     */
    public record Created(Customer customer, boolean replayed) {
    }

    /**
     * Searches by name (any case, any accent), by the digits of the phone, or by the exact RFC.
     *
     * @param query           what was typed; empty lists every customer
     * @param includeInactive whether the given-up and erased customers are listed too
     * @param page            the page, from 0
     * @param size            the size of a page, from 1 to {@value #MAX_PAGE_SIZE}
     * @return the page
     * @throws InvalidCustomerException if the page or the size is out of range
     */
    @Transactional(readOnly = true)
    public CustomerPage search(String query, boolean includeInactive, int page, int size) {
        if (page < 0 || size < 1 || size > MAX_PAGE_SIZE) {
            throw new InvalidCustomerException(List.of(new CustomerFieldError("page", "out_of_range")));
        }
        String text = query == null ? "" : query.strip();
        String digits = CustomerRules.phone(text);
        boolean phoneLike = digits != null && digits.matches("^\\+?[0-9]{3,15}$");
        String where = """
                WHERE (? OR is_active)
                  AND (? = '' OR search_text LIKE '%' || catalog_search_key(?) || '%' OR (? AND phone LIKE ? || '%') OR rfc = upper(?))
                """;
        Object[] arguments = {includeInactive, text, text, phoneLike, phoneLike ? digits : "", text};
        Long total = jdbc.queryForObject("SELECT count(*) FROM customer " + where, Long.class, arguments);
        List<Object> pageArguments = new ArrayList<>(List.of(arguments));
        pageArguments.add(size);
        pageArguments.add((long) page * size);
        List<CustomerSummary> items = jdbc.query("""
                SELECT id, name, phone, is_active, erased_at IS NOT NULL AS erased, rfc IS NOT NULL AS has_fiscal FROM customer
                """ + where + " ORDER BY search_text, id LIMIT ? OFFSET ?",
                (rs, row) -> new CustomerSummary(rs.getObject("id", UUID.class), rs.getString("name"), rs.getString("phone"),
                        rs.getBoolean("is_active"), rs.getBoolean("erased"), rs.getBoolean("has_fiscal")),
                pageArguments.toArray());
        return new CustomerPage(items, page, size, total == null ? 0 : total);
    }

    /**
     * Reads a customer with all its data.
     *
     * @param id the customer
     * @return the customer
     * @throws CustomerNotFoundException if the business has none with that id
     */
    @Transactional(readOnly = true)
    public Customer get(UUID id) {
        return find(id).orElseThrow(() -> new CustomerNotFoundException(id));
    }

    /**
     * Creates a customer from the panel. The privacy notice must have been accepted first: without it nothing is kept.
     * Repeating the same idempotency key returns the customer the first call made.
     *
     * @param actorId         the user who creates it
     * @param idempotencyKey  the key the panel sent
     * @param draft           what was typed
     * @param privacyAccepted whether the customer accepted the privacy notice
     * @return the customer, and whether it already existed for that key
     * @throws InvalidCustomerException if the notice was not accepted or the data breaks a rule
     */
    @Transactional
    public Created create(UUID actorId, UUID idempotencyKey, CustomerDraft draft, boolean privacyAccepted) {
        Objects.requireNonNull(idempotencyKey, "idempotencyKey");
        if (!privacyAccepted) {
            throw new InvalidCustomerException(List.of(new CustomerFieldError("privacyAccepted", "required")));
        }
        CustomerDraft clean = CustomerRules.clean(draft);
        Optional<UUID> earlier = jdbc.query("SELECT id FROM customer WHERE idempotency_key = ?",
                (rs, row) -> rs.getObject("id", UUID.class), idempotencyKey).stream().findFirst();
        if (earlier.isPresent()) {
            return new Created(get(earlier.get()), true);
        }
        UUID id = Uuid7.next();
        insert(id, clean, PRIVACY_NOTICE_VERSION, Instant.now(), actorId, 1, idempotencyKey);
        Customer customer = get(id);
        auditLog.record(new AuditEntry(actorId, "customer.created", "customer", id, null, fieldsJson(presentFields(customer))));
        publish(customer);
        return new Created(customer, false);
    }

    /**
     * Changes a customer from the panel. It needs the revision the screen read, so an old copy never overwrites a newer
     * change made at a register.
     *
     * @param actorId          the user who changes it
     * @param id               the customer
     * @param expectedRevision the revision the screen read
     * @param draft            the whole customer as the form shows it
     * @return the customer after the change
     * @throws CustomerNotFoundException if it does not exist
     * @throws StaleCustomerException    if it changed since the screen read it
     * @throws ErasedCustomerException   if it was erased
     * @throws InvalidCustomerException  if the data breaks a rule
     */
    @Transactional
    public Customer update(UUID actorId, UUID id, long expectedRevision, CustomerDraft draft) {
        CustomerDraft clean = CustomerRules.clean(draft);
        Customer before = lockForChange(id, expectedRevision);
        List<String> changed = changedFields(before, clean);
        if (changed.isEmpty()) {
            return before;
        }
        jdbc.update("""
                UPDATE customer SET name = ?, phone = ?, email = ?, rfc = ?, legal_name = ?, tax_regime = ?, postal_code = ?,
                       cfdi_use = ?, notes = ?, is_active = ?, revision = revision + 1, updated_at = now()
                WHERE id = ?
                """, values(clean, id));
        Customer after = get(id);
        auditLog.record(new AuditEntry(actorId, "customer.updated", "customer", id, revisionJson(before.revision()), fieldsJson(changed)));
        publish(after);
        return after;
    }

    /**
     * Erases the personal data of a customer at the request of the person (LFPDPPP, cancellation right). The name becomes
     * a placeholder and the sales keep pointing at the id, so the books do not change. It cannot be undone.
     *
     * @param actorId          the owner who erases it
     * @param id               the customer
     * @param expectedRevision the revision the screen read
     * @return the erased customer
     * @throws CustomerNotFoundException if it does not exist
     * @throws StaleCustomerException    if it changed since the screen read it
     * @throws ErasedCustomerException   if it was already erased
     */
    @Transactional
    public Customer erase(UUID actorId, UUID id, long expectedRevision) {
        Customer before = lockForChange(id, expectedRevision);
        jdbc.update("""
                UPDATE customer SET name = ?, phone = NULL, email = NULL, rfc = NULL, legal_name = NULL, tax_regime = NULL,
                       postal_code = NULL, cfdi_use = NULL, notes = NULL, is_active = false, erased_at = now(),
                       revision = revision + 1, updated_at = now()
                WHERE id = ?
                """, CustomerRules.ERASED_NAME, id);
        Customer after = get(id);
        auditLog.record(new AuditEntry(actorId, "customer.erased", "customer", id, revisionJson(before.revision()), fieldsJson(presentFields(before))));
        announceErasure(id, actorId);
        publish(after);
        return after;
    }

    /**
     * Stores the state of a customer that a register sent (ADR 0092). The copy with the higher revision wins; on a tie or
     * an older revision the core keeps its own copy and publishes it again, so the register that sent the old one
     * converges. An erased customer stays erased whatever arrives.
     *
     * @param incoming the state the register sent, already checked by the shared schema
     * @return {@code true} if the core stored it, {@code false} if it kept its own copy
     * @throws InvalidCustomerException if the data breaks a rule of the core
     */
    @Transactional(propagation = Propagation.MANDATORY)
    boolean receive(RegisterCustomer incoming) {
        CustomerDraft clean = incoming.erased() ? null : CustomerRules.clean(incoming.draft());
        Optional<Customer> stored = jdbc.query("SELECT " + COLUMNS + " FROM customer WHERE id = ? FOR UPDATE", this::map, incoming.id())
                .stream().findFirst();
        if (stored.isEmpty()) {
            insert(incoming.id(), incoming.erased() ? erasedDraft() : clean, incoming.privacyNoticeVersion(), incoming.privacyAcceptedAt(),
                    incoming.privacyRecordedBy(), incoming.revision(), null);
            if (incoming.erased()) {
                jdbc.update("UPDATE customer SET is_active = false, erased_at = now() WHERE id = ?", incoming.id());
                announceErasure(incoming.id(), incoming.savedBy());
            }
            receiveCreditLimit(incoming, null);
            Customer created = get(incoming.id());
            auditLog.record(new AuditEntry(incoming.savedBy(), "customer.created", "customer", incoming.id(), null,
                    fieldsJson(presentFields(created))));
            publish(created);
            return true;
        }
        Customer current = stored.get();
        if (incoming.revision() <= current.revision() || current.erased()) {
            publish(current);
            return false;
        }
        if (incoming.erased()) {
            jdbc.update("""
                    UPDATE customer SET name = ?, phone = NULL, email = NULL, rfc = NULL, legal_name = NULL, tax_regime = NULL,
                           postal_code = NULL, cfdi_use = NULL, notes = NULL, is_active = false, erased_at = now(), revision = ?,
                           updated_at = now()
                    WHERE id = ?
                    """, CustomerRules.ERASED_NAME, incoming.revision(), incoming.id());
            auditLog.record(new AuditEntry(incoming.savedBy(), "customer.erased", "customer", incoming.id(),
                    revisionJson(current.revision()), fieldsJson(presentFields(current))));
            announceErasure(incoming.id(), incoming.savedBy());
        } else {
            List<String> changed = changedFields(current, clean);
            Object[] values = values(clean, incoming.id());
            Object[] withRevision = new Object[values.length + 1];
            System.arraycopy(values, 0, withRevision, 0, values.length - 1);
            withRevision[values.length - 1] = incoming.revision();
            withRevision[values.length] = incoming.id();
            jdbc.update("""
                    UPDATE customer SET name = ?, phone = ?, email = ?, rfc = ?, legal_name = ?, tax_regime = ?, postal_code = ?,
                           cfdi_use = ?, notes = ?, is_active = ?, revision = ?, updated_at = now()
                    WHERE id = ?
                    """, withRevision);
            auditLog.record(new AuditEntry(incoming.savedBy(), "customer.updated", "customer", incoming.id(),
                    revisionJson(current.revision()), fieldsJson(changed)));
            receiveCreditLimit(incoming, current);
        }
        publish(get(incoming.id()));
        return true;
    }

    /**
     * Sets what a customer may owe on credit (F2-09, ADR 0097). Only the owner calls it; the permission table checks it.
     * The audit log keeps the limit before and after, because it is a decision of the business, not personal data.
     *
     * @param actorId          who changed it
     * @param id               the customer
     * @param expectedRevision the revision that was read
     * @param creditLimitCents the new limit in cents; 0 takes the credit away
     * @return the customer after the change
     * @throws InvalidCustomerException   if the limit is negative
     * @throws CustomerNotFoundException  if the customer does not exist
     * @throws StaleCustomerException     if someone changed it meanwhile
     * @throws ErasedCustomerException    if it was erased
     */
    @Transactional
    public Customer setCreditLimit(UUID actorId, UUID id, long expectedRevision, long creditLimitCents) {
        if (creditLimitCents < 0) {
            throw new InvalidCustomerException(List.of(new CustomerFieldError("creditLimitCents", "invalid_format")));
        }
        Customer before = lockForChange(id, expectedRevision);
        if (before.creditLimitCents() == creditLimitCents) {
            return before;
        }
        jdbc.update("UPDATE customer SET credit_limit_cents = ?, revision = revision + 1, updated_at = now() WHERE id = ?",
                creditLimitCents, id);
        Customer after = get(id);
        auditLog.record(new AuditEntry(actorId, "customer.credit_limit_changed", "customer", id,
                json.createObjectNode().put("creditLimitCents", before.creditLimitCents()).toString(),
                json.createObjectNode().put("creditLimitCents", creditLimitCents).toString()));
        publish(after);
        return after;
    }

    private void receiveCreditLimit(RegisterCustomer incoming, Customer current) {
        Long limit = incoming.creditLimitCents();
        long before = current == null ? 0 : current.creditLimitCents();
        if (limit == null || limit == before || incoming.erased()) {
            return;
        }
        jdbc.update("UPDATE customer SET credit_limit_cents = ? WHERE id = ?", limit, incoming.id());
        auditLog.record(new AuditEntry(incoming.savedBy(), "customer.credit_limit_changed", "customer", incoming.id(),
                json.createObjectNode().put("creditLimitCents", before).toString(),
                json.createObjectNode().put("creditLimitCents", limit).toString()));
    }

    private Customer lockForChange(UUID id, long expectedRevision) {
        Customer current = jdbc.query("SELECT " + COLUMNS + " FROM customer WHERE id = ? FOR UPDATE", this::map, id).stream().findFirst()
                .orElseThrow(() -> new CustomerNotFoundException(id));
        if (current.erased()) {
            throw new ErasedCustomerException(id);
        }
        if (current.revision() != expectedRevision) {
            throw new StaleCustomerException(current);
        }
        return current;
    }

    private void insert(UUID id, CustomerDraft clean, int noticeVersion, Instant acceptedAt, UUID recordedBy, long revision,
                        UUID idempotencyKey) {
        CustomerFiscal fiscal = clean.fiscal();
        jdbc.update("""
                INSERT INTO customer (id, name, phone, email, rfc, legal_name, tax_regime, postal_code, cfdi_use, notes, is_active,
                                      privacy_notice_version, privacy_accepted_at, privacy_recorded_by, revision, idempotency_key)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, id, clean.name(), clean.phone(), clean.email(), fiscal == null ? null : fiscal.rfc(),
                fiscal == null ? null : fiscal.legalName(), fiscal == null ? null : fiscal.taxRegime(),
                fiscal == null ? null : fiscal.postalCode(), fiscal == null ? null : fiscal.cfdiUse(), clean.notes(),
                clean.active(), noticeVersion, Timestamp.from(acceptedAt), recordedBy, revision, idempotencyKey);
    }

    /**
     * Tells the other modules, through the outbox, that the customer was erased, so they erase what they keep of it too
     * (ADR 0167). It runs in the transaction of the erasure: both are saved or neither is.
     */
    private void announceErasure(UUID customerId, UUID erasedBy) {
        UUID tenant = TenantContext.current().orElseThrow(() -> new IllegalStateException("An erasure needs the business of the transaction"));
        events.publishEvent(CustomerErased.of(Uuid7.next(), tenant, customerId, erasedBy));
    }

    private static CustomerDraft erasedDraft() {
        return new CustomerDraft(CustomerRules.ERASED_NAME, null, null, null, null, false);
    }

    private static Object[] values(CustomerDraft clean, UUID id) {
        CustomerFiscal fiscal = clean.fiscal();
        return new Object[] {clean.name(), clean.phone(), clean.email(), fiscal == null ? null : fiscal.rfc(),
            fiscal == null ? null : fiscal.legalName(), fiscal == null ? null : fiscal.taxRegime(),
            fiscal == null ? null : fiscal.postalCode(), fiscal == null ? null : fiscal.cfdiUse(), clean.notes(), clean.active(), id};
    }

    private Optional<Customer> find(UUID id) {
        return jdbc.query("SELECT " + COLUMNS + " FROM customer WHERE id = ?", this::map, id).stream().findFirst();
    }

    private Customer map(ResultSet rs, int row) throws SQLException {
        String rfc = rs.getString("rfc");
        CustomerFiscal fiscal = rfc == null ? null : new CustomerFiscal(rfc, rs.getString("legal_name"), rs.getString("tax_regime"),
                rs.getString("postal_code"), rs.getString("cfdi_use"));
        Timestamp erased = rs.getTimestamp("erased_at");
        return new Customer(rs.getObject("id", UUID.class), rs.getString("name"), rs.getString("phone"), rs.getString("email"), fiscal,
                rs.getString("notes"), rs.getBoolean("is_active"), erased == null ? null : erased.toInstant(),
                rs.getInt("privacy_notice_version"), rs.getTimestamp("privacy_accepted_at").toInstant(), rs.getLong("revision"),
                rs.getTimestamp("created_at").toInstant(), rs.getTimestamp("updated_at").toInstant(), rs.getLong("credit_limit_cents"));
    }

    /** The names of the fields that differ, never their values. */
    private static List<String> changedFields(Customer before, CustomerDraft after) {
        List<String> changed = new ArrayList<>();
        if (!Objects.equals(before.name(), after.name())) {
            changed.add("name");
        }
        if (!Objects.equals(before.phone(), after.phone())) {
            changed.add("phone");
        }
        if (!Objects.equals(before.email(), after.email())) {
            changed.add("email");
        }
        if (!Objects.equals(before.fiscal(), after.fiscal())) {
            changed.add("fiscal");
        }
        if (!Objects.equals(before.notes(), after.notes())) {
            changed.add("notes");
        }
        if (before.active() != after.active()) {
            changed.add(after.active() ? "reactivated" : "given_up");
        }
        return changed;
    }

    private static List<String> presentFields(Customer customer) {
        List<String> present = new ArrayList<>(List.of("name"));
        if (customer.phone() != null) {
            present.add("phone");
        }
        if (customer.email() != null) {
            present.add("email");
        }
        if (customer.fiscal() != null) {
            present.add("fiscal");
        }
        if (customer.notes() != null) {
            present.add("notes");
        }
        return present;
    }

    private String fieldsJson(List<String> fields) {
        ObjectNode node = json.createObjectNode();
        ArrayNode names = node.putArray("fields");
        fields.forEach(names::add);
        return node.toString();
    }

    private String revisionJson(long revision) {
        return json.createObjectNode().put("revision", revision).toString();
    }

    /** Announces the whole state of the customer to the registers of the business (ADR 0048). */
    private void publish(Customer customer) {
        ObjectNode payload = json.createObjectNode();
        payload.put("name", customer.name());
        putNullable(payload, "phone", customer.phone());
        putNullable(payload, "email", customer.email());
        if (customer.fiscal() == null) {
            payload.putNull("fiscal");
        } else {
            ObjectNode fiscal = payload.putObject("fiscal");
            fiscal.put("rfc", customer.fiscal().rfc());
            fiscal.put("legalName", customer.fiscal().legalName());
            fiscal.put("taxRegime", customer.fiscal().taxRegime());
            fiscal.put("postalCode", customer.fiscal().postalCode());
            fiscal.put("cfdiUse", customer.fiscal().cfdiUse());
        }
        putNullable(payload, "notes", customer.notes());
        payload.put("isActive", customer.active());
        payload.put("erased", customer.erased());
        payload.put("privacyNoticeVersion", customer.privacyNoticeVersion());
        payload.put("privacyAcceptedAt", customer.privacyAcceptedAt().toString());
        payload.put("revision", customer.revision());
        payload.put("creditLimitCents", customer.creditLimitCents());
        feed.publish(ChangePublisher.CUSTOMER, customer.id(), payload);
    }

    private static void putNullable(ObjectNode node, String field, String value) {
        if (value == null) {
            node.putNull(field);
        } else {
            node.put(field, value);
        }
    }
}
