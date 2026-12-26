package io.github.mauriciotorrez1.pos.core.accounting;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.BiFunction;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Creates the automatic entries that are missing in the business of the current context (ADR 0150): cuts, cut
 * revisions, collections outside a session, received purchases and payments to suppliers, oldest first. Each origin is
 * posted in its own transaction under the lock of the business, so a failure in one never blocks the others and two
 * runs at once store each entry once. A received purchase waits up to a day for its payable, a separate operation of
 * the register (ADR 0094), before it is posted without VAT.
 */
@Service
public class JournalGenerator {

    private static final Logger LOG = LoggerFactory.getLogger(JournalGenerator.class);

    private final JdbcTemplate jdbc;
    private final ChartOfAccounts chart;
    private final Journal journal;
    private final CutEntryBuilder cuts;
    private final PurchaseEntryBuilder purchases;
    private final TransactionTemplate transactions;

    JournalGenerator(JdbcTemplate jdbc, ChartOfAccounts chart, Journal journal, CutEntryBuilder cuts,
                     PurchaseEntryBuilder purchases, PlatformTransactionManager transactionManager) {
        this.jdbc = jdbc;
        this.chart = chart;
        this.journal = journal;
        this.cuts = cuts;
        this.purchases = purchases;
        this.transactions = new TransactionTemplate(transactionManager);
        this.transactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /**
     * Posts every automatic entry that is missing.
     *
     * @return how many entries were stored and how many origins failed
     */
    public Result generatePending() {
        Map<SystemAccount, UUID> accounts = transactions.execute(status -> chart.systemAccountIds());
        int[] counts = new int[2];
        run(pending("""
                SELECT c.id FROM cash_cut c
                WHERE NOT EXISTS (SELECT 1 FROM journal_entry e WHERE e.source_type = 'cash_cut' AND e.source_id = c.id)
                ORDER BY c.closed_at, c.id"""), EntrySource.CASH_CUT, cuts::buildCut, accounts, counts);
        run(pending("""
                SELECT r.id FROM cash_cut_revision r
                WHERE NOT EXISTS (SELECT 1 FROM journal_entry e WHERE e.source_type = 'cash_cut_revision' AND e.source_id = r.id)
                  AND EXISTS (SELECT 1 FROM journal_entry e WHERE e.source_type = 'cash_cut' AND e.source_id = r.cut_id)
                ORDER BY r.revised_at, r.id"""), EntrySource.CASH_CUT_REVISION, cuts::buildRevision, accounts, counts);
        run(pending("""
                SELECT a.id FROM account_entry a
                WHERE a.kind = 'payment' AND a.cash_session_id IS NULL
                  AND NOT EXISTS (SELECT 1 FROM journal_entry e WHERE e.source_type = 'account_payment' AND e.source_id = a.id)
                ORDER BY a.occurred_at, a.id"""), EntrySource.ACCOUNT_PAYMENT, cuts::buildAccountPayment, accounts, counts);
        run(pending("""
                SELECT r.id FROM purchase_receipt r
                WHERE NOT EXISTS (SELECT 1 FROM journal_entry e WHERE e.source_type = 'purchase_receipt' AND e.source_id = r.id)
                  AND (EXISTS (SELECT 1 FROM supplier_payable p WHERE p.receipt_id = r.id)
                       OR r.stored_at < now() - interval '1 day')
                ORDER BY r.received_at, r.id"""), EntrySource.PURCHASE_RECEIPT, purchases::buildReceipt, accounts, counts);
        run(pending("""
                SELECT p.id FROM supplier_payment p
                WHERE NOT EXISTS (SELECT 1 FROM journal_entry e WHERE e.source_type = 'supplier_payment' AND e.source_id = p.id)
                  AND EXISTS (SELECT 1 FROM journal_entry e WHERE e.source_type = 'purchase_receipt' AND e.source_id = p.receipt_id)
                ORDER BY p.paid_at, p.id"""), EntrySource.SUPPLIER_PAYMENT, purchases::buildPayment, accounts, counts);
        return new Result(counts[0], counts[1]);
    }

    private List<UUID> pending(String sql) {
        return transactions.execute(status -> jdbc.queryForList(sql, UUID.class));
    }

    private void run(List<UUID> ids, EntrySource source, BiFunction<UUID, Map<SystemAccount, UUID>, EntryDraft> builder,
                     Map<SystemAccount, UUID> accounts, int[] counts) {
        for (UUID id : ids) {
            try {
                Boolean created = transactions.execute(status -> {
                    journal.lock();
                    if (journal.hasEntryFor(source, id)) {
                        return false;
                    }
                    return journal.post(builder.apply(id, accounts), null).isPresent();
                });
                if (Boolean.TRUE.equals(created)) {
                    counts[0]++;
                }
            } catch (RuntimeException failure) {
                counts[1]++;
                LOG.warn("Could not post the entry of a {}: {}", source.code(), failure.getClass().getName());
            }
        }
    }

    /**
     * What one run did.
     *
     * @param created how many entries were stored
     * @param failed  how many origins could not be posted; they are tried again on the next run
     */
    public record Result(int created, int failed) {
    }
}
